// Accounts for private image registries. The panel keeps them encrypted and hands the whole list to
// the agent, which keeps it in a file only root reads; what needs a login takes it from here: the
// engine's pulls (X-Registry-Auth), `docker compose` (a DOCKER_CONFIG of its own) and the checks for
// new versions. A login never appears in an argument or an environment variable.
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
	REGISTRY_ACCOUNTS_FILE,
	REGISTRY_CONFIG_DIR
} from '../../src/lib/shared/sensitive-paths.ts';

export type RegistryAccount = { host: string; user: string; password: string };

export type AccountPaths = {
	/** The list as the panel gave it. */
	file: string;
	/** DOCKER_CONFIG of the compose runs: root's own configuration plus these logins. */
	configDir: string;
	/** root's own Docker configuration; a `docker login` made by hand keeps working. */
	own: string;
};
const PATHS: AccountPaths = {
	file: REGISTRY_ACCOUNTS_FILE,
	configDir: REGISTRY_CONFIG_DIR,
	own: `${process.env.HOME ?? '/root'}/.docker`
};

/** Docker Hub's logins are filed under its old address. */
const HUB = 'https://index.docker.io/v1/';
const isHub = (host: string) =>
	['docker.io', 'index.docker.io', 'registry-1.docker.io'].includes(host);
/** The registry an image name leads to, as an account names it. */
export function registryOf(image: string): string {
	const first = image.split('/')[0] ?? '';
	const named = image.includes('/') && (/[.:]/.test(first) || first === 'localhost');
	return !named || isHub(first) ? 'docker.io' : first;
}

async function writePrivate(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 });
	const tmp = `${path}.new`;
	await writeFile(tmp, text, { mode: 0o600 });
	await chmod(tmp, 0o600);
	await rename(tmp, path);
}

export async function saveAccounts(
	accounts: readonly RegistryAccount[],
	paths: AccountPaths = PATHS
): Promise<void> {
	if (accounts.length === 0) {
		await rm(paths.file, { force: true });
		await rm(paths.configDir, { recursive: true, force: true });
		return;
	}
	await writePrivate(paths.file, JSON.stringify({ accounts }));
	// compose's copy is written anew before each run: until then it would keep a login that was
	// just removed or changed
	await rm(join(paths.configDir, 'config.json'), { force: true });
}

export async function listAccounts(paths: AccountPaths = PATHS): Promise<RegistryAccount[]> {
	try {
		return (JSON.parse(await readFile(paths.file, 'utf8')) as { accounts: RegistryAccount[] })
			.accounts;
	} catch {
		return [];
	}
}

export const accountFor = async (
	host: string,
	paths: AccountPaths = PATHS
): Promise<RegistryAccount | undefined> => {
	const name = isHub(host) ? 'docker.io' : host;
	return (await listAccounts(paths)).find((a) => a.host === name);
};

/** The header the engine's pull takes a login in; nothing for a registry without an account. */
export async function engineAuth(
	image: string,
	paths: AccountPaths = PATHS
): Promise<Record<string, string>> {
	const a = await accountFor(registryOf(image), paths);
	if (!a) return {};
	const auth = {
		username: a.user,
		password: a.password,
		serveraddress: isHub(a.host) ? HUB : a.host
	};
	// padded base64url, which is what the engine decodes
	const text = Buffer.from(JSON.stringify(auth)).toString('base64');
	return { 'X-Registry-Auth': text.replaceAll('+', '-').replaceAll('/', '_') };
}

/**
 * Environment for `docker compose`: with accounts, a configuration folder written anew from root's
 * own file, so its other settings, logins and plugins stay. Without accounts nothing changes.
 */
export async function composeEnv(paths: AccountPaths = PATHS): Promise<Record<string, string>> {
	const accounts = await listAccounts(paths);
	if (accounts.length === 0) return {};
	let own: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(await readFile(join(paths.own, 'config.json'), 'utf8')) as unknown;
		if (parsed && typeof parsed === 'object') own = parsed as Record<string, unknown>;
	} catch {
		// root never logged in anywhere
	}
	const auths = { ...(own.auths as Record<string, unknown> | undefined) };
	const helpers = { ...(own.credHelpers as Record<string, unknown> | undefined) };
	for (const a of accounts) {
		const key = isHub(a.host) ? HUB : a.host;
		auths[key] = { auth: Buffer.from(`${a.user}:${a.password}`).toString('base64') };
		// a helper for the same registry would be asked instead of the login above
		delete helpers[key];
		delete helpers[a.host];
	}
	const config: Record<string, unknown> = {
		...own,
		auths,
		credHelpers: helpers,
		cliPluginsExtraDirs: [
			...((own.cliPluginsExtraDirs as string[] | undefined) ?? []),
			join(paths.own, 'cli-plugins')
		]
	};
	delete config.credsStore;
	await writePrivate(join(paths.configDir, 'config.json'), JSON.stringify(config));
	return { DOCKER_CONFIG: paths.configDir };
}
