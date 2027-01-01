// Puts the panel's own build of Caddy in place of the packaged one, and back
// (src/lib/shared/caddy-filter.ts says what it is and why). A restart of Caddy is needed for it: the
// sites do not answer for a second or two. A build that does not come up is taken back.
import { chmod, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CADDY_FILTER, filterAsset } from '../../../src/lib/shared/caddy-filter.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import {
	FILTER_DIR,
	FILTER_DROPIN,
	filterChosen,
	filterDropin,
	filterState,
	missingModule
} from '../caddy-bin.ts';
import { downloadVerified, goArch } from '../download.ts';
import { putInPlace } from '../part-file.ts';
import { cleanup } from '../cancel.ts';
import { exec } from '../exec.ts';
import { forgetStarts } from '../os/units.ts';
import { writeDurable } from '../os/system-file.ts';
import { adminRequest, CADDY_CONFIG_FILE, caddyTurn } from './caddy.ts';
import { CADDY_LOG_DIR, maskFindings } from './caddy-access.ts';
import { defineOp, type OpContext } from './registry.ts';

const RELEASE = `https://github.com/alitalipcalikoglu/atc-server/releases/download/v${CADDY_FILTER.release}`;

type Deps = {
	arch: () => Promise<string>;
	download: (name: string, to: string, sum: string) => Promise<void>;
	/** Throws when the build cannot run here or lacks what it is for. */
	check: (bin: string) => Promise<void>;
	restart: () => Promise<void>;
	/** Whether Caddy answers. */
	up: () => Promise<boolean>;
};
const system: Pick<Deps, 'restart' | 'up'> = {
	restart: async () => {
		await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
		await forgetStarts('caddy');
		await exec('systemctl', ['restart', 'caddy'], { timeoutMs: 90_000 });
	},
	up: () =>
		adminRequest('GET', '/config/').then(
			(r) => r.status === 200,
			() => false
		)
};
export const filterDeps = (ctx: Pick<OpContext, 'emit' | 'signal'>): Deps => ({
	...system,
	arch: async () => goArch((await exec('uname', ['-m'])).stdout.trim()),
	download: (name, to, sum) => downloadVerified(RELEASE, name, to, ctx, { [name]: sum }),
	check: async (bin) => {
		const missing = await missingModule(bin);
		if (missing)
			throw new AgentError('exec_failed', `the downloaded Caddy does not have ${missing}`);
	}
});

const UP_TRIES = 40;
async function comesUp(d: Pick<Deps, 'up'>): Promise<boolean> {
	for (let i = 0; i < UP_TRIES; i++) {
		if (await d.up()) return true;
		await sleep(500);
	}
	return false;
}

/** Downloads the build when it is not there; the file is only given its name once it was checked. */
async function fetchBuild(ctx: Pick<OpContext, 'emit' | 'signal'>, d: Deps): Promise<string> {
	const arch = await d.arch();
	if (arch !== 'amd64' && arch !== 'arm64')
		throw new AgentError('bad_request', `there is no build for ${arch}`);
	const dir = join(FILTER_DIR, CADDY_FILTER.version);
	const bin = join(dir, 'caddy');
	await mkdir(dir, { recursive: true, mode: 0o755 });
	const part = join(dir, '.caddy.part');
	try {
		await d.download(filterAsset(arch), part, CADDY_FILTER.sha256[arch]);
		await chmod(part, 0o755);
		await d.check(part);
		await putInPlace(part, bin);
	} finally {
		await rm(part, { force: true });
	}
	ctx.emit('log', { line: `Caddy ${CADDY_FILTER.version} is ready` });
	return bin;
}

/** Writes the drop-in (null: removes it) and restarts Caddy; what was there comes back when it does not start. */
async function switchTo(dropin: string | null, d: Pick<Deps, 'restart' | 'up'>): Promise<void> {
	const before = await readFile(FILTER_DROPIN, 'utf8').catch(() => null);
	const put = (text: string | null) =>
		text === null
			? rm(FILTER_DROPIN, { force: true })
			: writeDurable(FILTER_DROPIN, text, { mode: 0o644, uid: 0, gid: 0 });
	let why = 'it does not answer';
	try {
		await put(dropin);
		await d.restart();
		if (await comesUp(d)) return;
	} catch (err) {
		why = errMessage(err);
	}
	// also after a cancel: the file was back and Caddy was not started again, or stayed stopped
	await cleanup(async () => {
		await put(before);
		await d.restart();
	});
	throw new AgentError('exec_failed', `Caddy did not start with the other build: ${why}`);
}

export async function installFilter(
	ctx: Pick<OpContext, 'emit' | 'signal'>,
	d: Deps = filterDeps(ctx)
): Promise<string> {
	const bin = await fetchBuild(ctx, d);
	// only now: a download takes minutes on a slow line, and no site could be saved meanwhile
	await caddyTurn(() => switchTo(filterDropin(bin, CADDY_CONFIG_FILE), d));
	// the builds of before; the one that runs now stays
	for (const old of await readdir(FILTER_DIR).catch(() => [] as string[]))
		if (old !== CADDY_FILTER.version)
			await rm(join(FILTER_DIR, old), { recursive: true, force: true });
	await maskFindings();
	return CADDY_FILTER.version;
}

export async function removeFilter(d: Pick<Deps, 'restart' | 'up'> = system): Promise<void> {
	await caddyTurn(async () => {
		if (await filterChosen()) await switchTo(null, d);
	});
	await rm(FILTER_DIR, { recursive: true, force: true });
	// what its firewall wrote down: nothing would throw it away any more
	for (const name of await readdir(CADDY_LOG_DIR).catch(() => [] as string[]))
		if (/^waf[\w.-]*\.log$/.test(name)) await rm(join(CADDY_LOG_DIR, name), { force: true });
}

defineOp('caddy.filter.status', () => filterState());
defineOp('caddy.filter.install', async (_p, ctx) => ({
	ok: true as const,
	version: await installFilter(ctx)
}));
defineOp('caddy.filter.remove', async () => {
	await removeFilter();
	return { ok: true as const };
});
