// restic's cache on this server: how much it takes, and what of it is no longer of use.
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { defineOp } from './registry.ts';
import { RESTIC_CACHE } from './restic-run.ts';

/** Whether a process named restic runs on the server (one the agent before this one started, too). */
async function resticRuns(): Promise<boolean> {
	for (const pid of await readdir('/proc').catch(() => []))
		if (/^\d+$/.test(pid)) {
			const name = await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '');
			if (name.trim() === 'restic') return true;
		}
	return false;
}

/** A cache folder nothing used for this long is of a repository that is gone or needs none. */
export const CACHE_MAX_AGE_MS = 7 * 86_400_000;

/**
 * Removes the cache of every repository that was not used for a week: restic does it itself when it
 * uses its cache, which on a server whose repositories are all on its own disks is never (they run
 * without one), so what was there stayed. Nothing while a restic runs.
 */
export async function sweepOldCaches(
	dir = RESTIC_CACHE,
	now = Date.now(),
	running: () => Promise<boolean> = resticRuns
): Promise<number> {
	const names = (await readdir(dir).catch(() => [])).filter((n) => /^[0-9a-f]{16,}$/.test(n));
	if (names.length === 0 || (await running())) return 0;
	let removed = 0;
	for (const name of names) {
		// restic touches the folder of a repository whenever it opens it
		const used = await stat(`${dir}/${name}`).then(
			(s) => s.mtimeMs,
			() => null
		);
		if (used === null || now - used < CACHE_MAX_AGE_MS) continue;
		await rm(`${dir}/${name}`, { recursive: true, force: true });
		removed++;
	}
	return removed;
}

defineOp('restic.cache', async ({ clear }) => {
	const size = async () =>
		Number(
			(
				await exec('du', ['-sb', '--', RESTIC_CACHE], { okCodes: [0, 1], timeoutMs: 120_000 })
			).stdout.split('\t')[0] ?? 0
		) || 0;
	const bytes = await size();
	if (!clear) return { bytes, cleared: false };
	if (await resticRuns())
		throw new AgentError(
			'conflict',
			'a backup, a check or a restore is running: try again after it'
		);
	for (const name of await readdir(RESTIC_CACHE).catch(() => []))
		await rm(`${RESTIC_CACHE}/${name}`, { recursive: true, force: true });
	return { bytes, cleared: true };
});

/**
 * Removes what a `check` that was killed left behind: it downloads the metadata of the repository
 * into a cache of its own (`restic-check-cache-…`) and removes it when it ends, which a kill does
 * not let it. Nothing while a restic runs: one started by the agent before this one may be a check.
 */
export async function sweepCheckCaches(
	dir = RESTIC_CACHE,
	running: () => Promise<boolean> = resticRuns
): Promise<number> {
	const left = (await readdir(dir).catch(() => [])).filter((n) =>
		n.startsWith('restic-check-cache-')
	);
	if (left.length === 0 || (await running())) return 0;
	for (const name of left) await rm(`${dir}/${name}`, { recursive: true, force: true });
	return left.length;
}
