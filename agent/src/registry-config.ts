// Reads an image's config (exposed ports, volumes, platforms) from its registry without
// pulling it: the OCI distribution API, with an anonymous token or the login of a registry account.
// Only well-known public registries and those with an account are contacted, so an image name can
// never make the agent (root) call an address nobody entered.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { jsonBounded } from './bounded-body.ts';

export type ImageConfig = {
	/** False when the image has no build for this server's architecture. */
	supported: boolean;
	architectures: string[];
	/** The default command is a bare shell, which ends at once without a terminal (alpine, ubuntu). */
	shellOnly: boolean;
	ports: { port: number; proto: 'tcp' | 'udp' }[];
	volumes: string[];
};
type EngineConfig = {
	Entrypoint?: string[] | null;
	Cmd?: string[] | null;
	ExposedPorts?: Record<string, unknown> | null;
	Volumes?: Record<string, unknown> | null;
};
type Fetch = (
	url: string,
	headers: Record<string, string>,
	method?: 'GET' | 'HEAD'
) => Promise<Response>;

/** Registry host in an image name → API host. lscr.io only redirects to ghcr.io. */
const REGISTRIES: Record<string, string> = {
	'docker.io': 'registry-1.docker.io',
	'index.docker.io': 'registry-1.docker.io',
	'ghcr.io': 'ghcr.io',
	'lscr.io': 'ghcr.io',
	'quay.io': 'quay.io',
	'mcr.microsoft.com': 'mcr.microsoft.com',
	'gcr.io': 'gcr.io',
	'public.ecr.aws': 'public.ecr.aws',
	'registry.gitlab.com': 'registry.gitlab.com'
};
const TOKEN_HOSTS = new Set([...Object.values(REGISTRIES), 'auth.docker.io', 'gitlab.com']);
const MAX_JSON = 4 * 1024 * 1024;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const MANIFESTS = [
	'application/vnd.oci.image.index.v1+json',
	'application/vnd.docker.distribution.manifest.list.v2+json',
	'application/vnd.oci.image.manifest.v1+json',
	'application/vnd.docker.distribution.manifest.v2+json'
].join(', ');

/** What a registry account adds: its host is asked too, with its login. */
export type Login = { host: string; user: string; password: string };

/** "nginx:1.27" → API host, repository and tag/digest; null for a registry that is not on the list. */
export function parseImageRef(
	image: string,
	login?: Login
): { host: string; repo: string; reference: string } | null {
	const [path = '', digest] = image.split('@');
	const colon = path.lastIndexOf(':');
	const tagged = colon > path.lastIndexOf('/');
	const name = tagged ? path.slice(0, colon) : path;
	const tag = tagged ? path.slice(colon + 1) : 'latest';
	const first = name.split('/')[0] ?? '';
	const hasHost = name.includes('/') && (/[.:]/.test(first) || first === 'localhost');
	const registry = hasHost ? first : 'docker.io';
	const host = Object.hasOwn(REGISTRIES, registry)
		? REGISTRIES[registry]
		: login?.host === registry
			? registry
			: undefined;
	if (!host) return null;
	let repo = hasHost ? name.slice(first.length + 1) : name;
	if (host === 'registry-1.docker.io' && !repo.includes('/')) repo = `library/${repo}`;
	// every path segment starts and ends with a letter or digit, so ".." cannot leave /v2/
	if (!repo.split('/').every((x) => /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(x))) return null;
	const reference = digest ?? tag;
	if (!DIGEST.test(reference) && !/^\w[\w.-]{0,127}$/.test(reference)) return null;
	return { host, repo, reference };
}

/** The fields the create form needs from an image's `config` object (registry and engine agree). */
export function readConfig(
	c: EngineConfig | null | undefined
): Pick<ImageConfig, 'shellOnly' | 'ports' | 'volumes'> {
	const ports: ImageConfig['ports'] = [];
	for (const key of Object.keys(c?.ExposedPorts ?? {})) {
		const m = /^(\d{1,5})(?:\/(tcp|udp))?$/.exec(key);
		if (m) ports.push({ port: Number(m[1]), proto: m[2] === 'udp' ? 'udp' : 'tcp' });
	}
	const cmd = c?.Cmd ?? [];
	const shellOnly =
		!c?.Entrypoint?.length &&
		cmd.length === 1 &&
		/^(?:\/(?:usr\/)?bin\/)?(?:ba|a|da|z)?sh$/.test(cmd[0] ?? '');
	return { shellOnly, ports, volumes: Object.keys(c?.Volumes ?? {}) };
}

/** Stops at the bound: the registry is whatever the account's owner wrote (audit 2026-12-23). */
const body = <T>(r: Response): Promise<T> => jsonBounded<T>(r, MAX_JSON, 'registry answer');

/** A registry on this server answers without TLS, as Docker itself expects of one there. */
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+)(:\d+)?$/;
const originOf = (host: string): string => `${LOOPBACK.test(host) ? 'http' : 'https'}://${host}`;

const basic = (login: Login): string =>
	`Basic ${Buffer.from(`${login.user}:${login.password}`).toString('base64')}`;

/**
 * The authorization a registry's challenge asks for. The token address is the registry's own choice:
 * a well-known one for the public registries; for an account's registry any https address, as Docker
 * itself does (GitLab's registry sends to the GitLab server).
 */
async function authorize(
	challenge: string,
	repo: string | null,
	get: Fetch,
	login?: Login
): Promise<string> {
	if (/^Basic/i.test(challenge)) {
		if (!login) throw new AgentError('not_found', 'image not found');
		return basic(login);
	}
	const part = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(challenge)?.[1];
	const realm = new URL(part('realm') ?? 'invalid:');
	const ownRegistry = login !== undefined && !Object.hasOwn(REGISTRIES, login.host);
	if (realm.protocol !== 'https:' || !(ownRegistry || TOKEN_HOSTS.has(realm.host)))
		throw new AgentError('forbidden', 'unexpected registry token address');
	const service = part('service');
	if (service) realm.searchParams.set('service', service);
	if (login) realm.searchParams.set('account', login.user);
	if (repo) realm.searchParams.set('scope', `repository:${repo}:pull`);
	const r = await get(realm.href, login ? { authorization: basic(login) } : {});
	if (!r.ok)
		throw new AgentError(
			login && [401, 403].includes(r.status) ? 'forbidden' : 'not_found',
			`registry token: HTTP ${r.status}`
		);
	const t = await body<{ token?: string; access_token?: string }>(r);
	return `Bearer ${t.token ?? t.access_token ?? ''}`;
}

/** Whether the registry takes the login; rejects with its answer when it does not. */
export async function checkLogin(login: Login, get: Fetch): Promise<void> {
	const host = Object.hasOwn(REGISTRIES, login.host) ? REGISTRIES[login.host] : login.host;
	const url = `${originOf(host ?? login.host)}/v2/`;
	const first = await get(url, {});
	// a registry open to everyone may still check a login it is given: a refused one is reported
	if (first.ok) {
		const r = await get(url, { authorization: basic(login) });
		if (r.status === 401 || r.status === 403)
			throw new AgentError('forbidden', `the registry refused the login: HTTP ${r.status}`);
		return;
	}
	const challenge = first.headers.get('www-authenticate');
	if (first.status !== 401 || !challenge)
		throw new AgentError('not_found', `no registry answers at ${login.host}: HTTP ${first.status}`);
	const r = await get(url, { authorization: await authorize(challenge, null, get, login) });
	if (r.status === 401 || r.status === 403)
		throw new AgentError('forbidden', `the registry refused the login: HTTP ${r.status}`);
	if (!r.ok) throw new AgentError('exec_failed', `registry: HTTP ${r.status}`);
}

export async function registryConfig(
	image: string,
	arch: string,
	get: Fetch,
	login?: Login
): Promise<ImageConfig> {
	const ref = parseImageRef(image, login);
	if (!ref) throw new AgentError('bad_request', 'this registry is not supported');
	const base = `${originOf(ref.host)}/v2/${ref.repo}`;
	let auth: Record<string, string> = {};
	const load = async <T>(path: string): Promise<T> => {
		const headers = { accept: MANIFESTS };
		let r = await get(`${base}${path}`, { ...headers, ...auth });
		const challenge = r.headers.get('www-authenticate');
		if (r.status === 401 && !auth.authorization && challenge) {
			auth = { authorization: await authorize(challenge, ref.repo, get, login) };
			r = await get(`${base}${path}`, { ...headers, ...auth });
		}
		// registries answer 401/403 for a repository that does not exist or is private
		if ([401, 403, 404].includes(r.status)) throw new AgentError('not_found', 'image not found');
		if (!r.ok) throw new AgentError('exec_failed', `registry: HTTP ${r.status}`);
		return body<T>(r);
	};
	const digest = (d: string | undefined): string => {
		if (!d || !DIGEST.test(d)) throw new AgentError('exec_failed', 'unexpected registry answer');
		return d;
	};
	type Manifest = {
		config?: { digest?: string };
		manifests?: { digest?: string; platform?: { os?: string; architecture?: string } }[];
	};
	let manifest = await load<Manifest>(`/manifests/${ref.reference}`);
	let architectures: string[] = [];
	if (manifest.manifests) {
		// attestation entries carry the platform "unknown/unknown"
		const linux = manifest.manifests.filter((x) => x.platform?.os === 'linux');
		architectures = [...new Set(linux.map((x) => x.platform?.architecture ?? ''))].filter(Boolean);
		const own = linux.find((x) => x.platform?.architecture === arch);
		if (!own) return { supported: false, architectures, shellOnly: false, ports: [], volumes: [] };
		manifest = await load<Manifest>(`/manifests/${digest(own.digest)}`);
	}
	const blob = await load<{ architecture?: string; config?: EngineConfig }>(
		`/blobs/${digest(manifest.config?.digest)}`
	);
	if (architectures.length === 0 && blob.architecture) architectures = [blob.architecture];
	return {
		supported: architectures.length === 0 || architectures.includes(arch),
		architectures,
		...readConfig(blob.config)
	};
}

/**
 * The digest the registry gives for an image's tag now (the index for a multi-platform image, as
 * `RepoDigests` records it after a pull), from a HEAD request: registries do not count it as a pull,
 * and nothing but headers travels. Null for a registry that is not on the list.
 */
export async function registryDigest(
	image: string,
	get: Fetch,
	login?: Login
): Promise<string | null> {
	const ref = parseImageRef(image, login);
	if (!ref) return null;
	if (DIGEST.test(ref.reference)) return ref.reference;
	const url = `${originOf(ref.host)}/v2/${ref.repo}/manifests/${ref.reference}`;
	const headers = { accept: MANIFESTS };
	let r = await get(url, headers, 'HEAD');
	const challenge = r.headers.get('www-authenticate');
	if (r.status === 401 && challenge)
		r = await get(
			url,
			{ ...headers, authorization: await authorize(challenge, ref.repo, get, login) },
			'HEAD'
		);
	if ([401, 403, 404].includes(r.status)) throw new AgentError('not_found', 'image not found');
	if (!r.ok) throw new AgentError('exec_failed', `registry: HTTP ${r.status}`);
	const digest = r.headers.get('docker-content-digest') ?? '';
	if (!DIGEST.test(digest)) throw new AgentError('exec_failed', 'registry gave no digest');
	return digest;
}
