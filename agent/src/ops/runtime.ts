// Per-app Node runtimes under /opt/atc-server/runtimes, downloaded from nodejs.org: the archive has
// to have the sum the list of the release names, and that list the signature of Node's release team.
import { youngerThan } from '../../../src/lib/shared/age.ts';
import { downloadSummed, findSum } from '../download.ts';
import { fetchOut } from '../fetch-out.ts';
import { chmod, lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defineOp, type OpContext } from './registry.ts';
import { ensurePackage } from './remote-disks.ts';
import { exec } from '../exec.ts';
import { signedBy } from '../node-signature.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { jsonBounded, readBounded } from '../bounded-body.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import {
	pickNodeRelease,
	satisfies,
	type NodeRelease
} from '../../../src/lib/shared/node-range.ts';

export const RUNTIMES_DIR = process.env.ATC_RUNTIMES_DIR ?? '/opt/atc-server/runtimes';
const DIST = 'https://nodejs.org/dist';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

export const runtimePath = (version: string) => join(RUNTIMES_DIR, `node-${version}-linux-${arch}`);
/** The folder of a version and nothing after its name: one still being unpacked is not a version. */
const FOLDER = /^node-(v\d+\.\d+\.\d+)-linux-(?:x64|arm64)$/;
const stagingOf = (dest: string) => `${dest}.staging`;
const partOf = (version: string) =>
	join(RUNTIMES_DIR, `.node-${version}-linux-${arch}.tar.xz.part`);
/** One installation or removal of a version at a time: two of them shared the files they work in. */
const inTurn = <T>(version: string, fn: () => Promise<T>) => oneAtATime(`runtime:${version}`, fn);

defineOp('runtime.list', async () => {
	const names = await readdir(RUNTIMES_DIR).catch(() => [] as string[]);
	const runtimes = [];
	for (const n of names) {
		const m = FOLDER.exec(n);
		if (!m) continue;
		const bin = join(RUNTIMES_DIR, n, 'bin', 'node');
		if (await stat(bin).catch(() => null))
			runtimes.push({ version: m[1]!, path: join(RUNTIMES_DIR, n), bin });
	}
	return {
		runtimes: runtimes.sort((a, b) =>
			b.version.localeCompare(a.version, undefined, { numeric: true })
		)
	};
});

/**
 * Agent start: archives and folders of an installation the agent ended in. Their names are the
 * agent's own, in a folder only root writes to, and no installation runs yet.
 */
export async function sweepRuntimeLeftovers(dir = RUNTIMES_DIR): Promise<string[]> {
	const left = (await readdir(dir).catch(() => [] as string[])).filter(
		(n) => /^\.node-.+\.tar\.xz\.part$/.test(n) || /^node-.+\.staging$/.test(n)
	);
	for (const name of left) await rm(join(dir, name), { recursive: true, force: true });
	return left;
}

defineOp('runtime.install', ({ version }, ctx: OpContext) =>
	inTurn(version, () => install(version, ctx))
);

/** The file alone says nothing: after a power cut it can be there and be empty. */
const runs = async (bin: string, version: string): Promise<boolean> =>
	(await exec(bin, ['-v'], { timeoutMs: 20_000 }).catch(() => null))?.stdout.trim() === version;

async function install(version: string, ctx: OpContext) {
	const dest = runtimePath(version);
	if (await runs(join(dest, 'bin', 'node'), version))
		return { ok: true as const, path: dest, bin: join(dest, 'bin', 'node') };
	await mkdir(RUNTIMES_DIR, { recursive: true, mode: 0o755 });
	const file = `node-${version}-linux-${arch}.tar.xz`;
	ctx.emit('progress', { phase: 'checksums', pct: 0 });
	const sums = await small(version, 'SHASUMS256.txt', 1024 * 1024);
	if (!sums) throw new AgentError('not_found', `Node ${version} has no SHASUMS256.txt`);
	// the program that checks the signature comes with install.sh; a server without it gets it here
	await ensurePackage('gpgv', ctx.emit).catch(() => undefined);
	// before a byte of the archive: a list nobody of the release team signed names no sum to trust
	const by = await signedBy(version, sums, await small(version, 'SHASUMS256.txt.sig', 64 * 1024));
	const who = by.signer.replace(/\s*<[^>]*>$/, '');
	ctx.emit('log', { line: `-- the list of sums is signed by ${who} (${by.key})` });
	const expected = findSum(sums.toString('utf8'), file);
	if (!expected) throw new AgentError('not_found', `${file} is not in SHASUMS256.txt`);
	const tmp = partOf(version);
	const staging = stagingOf(dest);
	try {
		await downloadSummed(`${DIST}/${version}`, file, tmp, expected, ctx);
		ctx.emit('progress', { phase: 'extract', pct: 100 });
		await rm(staging, { recursive: true, force: true });
		await mkdir(staging, { recursive: true });
		// Node's archives name an ordinary account (1001) as the owner of every file and tar run by
		// root keeps what the archive says: whoever has that number on this server would own a program
		// that root runs
		await exec('tar', ['-xJf', tmp, '-C', staging, '--strip-components=1', '--no-same-owner'], {
			timeoutMs: 300_000,
			worker: true
		});
		// a tree of thousands of files: the whole file system in one go, then the name
		await exec('sync', ['-f', staging], { timeoutMs: 300_000 });
		// what is there does not run (install above): a power cut left it half written
		await rm(dest, { recursive: true, force: true });
		await rename(staging, dest);
		await exec('sync', ['-f', RUNTIMES_DIR], { timeoutMs: 300_000 });
	} finally {
		// whatever stopped it (a full disk, the time limit, a cancel): nothing half made stays
		await rm(tmp, { force: true });
		await rm(staging, { recursive: true, force: true });
	}
	await chmod(dest, 0o755);
	return { ok: true as const, path: dest, bin: join(dest, 'bin', 'node') };
}

/**
 * A small file of a release, whole; null where the release has none. Never more than `max` bytes:
 * what answers decides how much it sends, and this process has little room.
 */
async function small(version: string, name: string, max: number): Promise<Buffer | null> {
	const res = await fetchOut(`${DIST}/${version}/${name}`, { signal: AbortSignal.timeout(30_000) });
	if (res.status === 404) return null;
	if (!res.ok || !res.body) throw new AgentError('exec_failed', `${name}: HTTP ${res.status}`);
	return readBounded(res, max, name);
}

defineOp('runtime.remove', ({ version }) =>
	inTurn(version, async () => {
		const dest = runtimePath(version);
		// what an installation cut short left is the version's too
		for (const path of [dest, stagingOf(dest)]) await rm(path, { recursive: true, force: true });
		await rm(partOf(version), { force: true });
		return { ok: true as const };
	})
);

/** Where the Node this agent runs on was unpacked (`/opt/atc-server/runtime`). */
const ownBase = () => dirname(dirname(dirname(process.execPath)));

/**
 * Gives every Node folder to root. An installation made before 1.62.2 unpacked them with the owner
 * the archive names (1001): the account with that number could replace the `node` that root runs.
 * Looks at the folder and its `node` only, tar wrote one owner on all of it. Answers what changed.
 */
export async function ownRuntimes(
	bases: string[] = [RUNTIMES_DIR, ownBase()],
	deps: { owner?: number; chown?: (dir: string, owner: number) => Promise<unknown> } = {}
): Promise<string[]> {
	const owner = deps.owner ?? 0;
	// only root gives files away
	if (!deps.chown && process.getuid?.() !== 0) return [];
	const chown =
		deps.chown ??
		((dir: string, to: number) =>
			exec('chown', ['-hR', `${to}:${to}`, '--', dir], { timeoutMs: 120_000 }));
	const changed: string[] = [];
	for (const base of new Set(bases)) {
		for (const name of await readdir(base).catch(() => [] as string[])) {
			if (!name.startsWith('node-')) continue;
			const dir = join(base, name);
			const folder = await lstat(dir).catch(() => null);
			if (!folder?.isDirectory()) continue;
			const bin = await lstat(join(dir, 'bin', 'node')).catch(() => null);
			if (folder.uid === owner && (!bin || bin.uid === owner)) continue;
			await chown(dir, owner);
			changed.push(dir);
		}
	}
	return changed;
}

export { satisfies };

let distCache: { at: number; list: NodeRelease[] } | null = null;
/** The list of every Node release is a few hundred kilobytes and grows by a line a week. */
const DIST_INDEX_MAX = 8 * 1024 * 1024;

defineOp('runtime.resolve', async ({ range }) => {
	if (!distCache || !youngerThan(distCache.at, 3600_000)) {
		const r = await fetchOut(`${DIST}/index.json`, { signal: AbortSignal.timeout(30_000) });
		if (!r.ok) throw new AgentError('exec_failed', `nodejs.org index: HTTP ${r.status}`);
		const list = await jsonBounded<NodeRelease[]>(r, DIST_INDEX_MAX, 'nodejs.org index');
		distCache = { at: Date.now(), list };
	}
	return pickNodeRelease(distCache.list, range);
});
