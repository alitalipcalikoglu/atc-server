// Whether a container does anything. A dump is loaded without a time limit: a big one takes hours,
// and long after its last line was read the database still builds its indexes. What tells that work
// from one that waits for good (a lock nobody gives back, a database that hangs) is that the
// container uses the processor or the disk.
import { readFile } from 'node:fs/promises';
import { containerGroups } from '../memory-watch.ts';
import { api, json } from './docker-engine.ts';

/** Processor time in microseconds and bytes read and written, since the container started. */
export type Work = { cpuUs: number; ioBytes: number };

/** From the files of its control group; null when they are not there. */
export async function readWork(dir: string): Promise<Work | null> {
	const [cpu, io] = await Promise.all(
		['cpu.stat', 'io.stat'].map((name) => readFile(`${dir}/${name}`, 'utf8').catch(() => null))
	);
	const used = /^usage_usec (\d+)/m.exec(cpu ?? '')?.[1];
	// (a kernel that counts no disk use: a database that only reads and writes would look idle)
	if (used === undefined || typeof io !== 'string') return null;
	let ioBytes = 0;
	for (const [, n] of io.matchAll(/\b[rw]bytes=(\d+)/g)) ioBytes += Number(n);
	return { cpuUs: Number(used), ioBytes };
}

/** An idle database looks after itself and answers its health check: about one part in a hundred. */
const BUSY_SHARE = 0.05;
const BUSY_BYTES_PER_SEC = 32 * 1024;

export const worked = (before: Work, now: Work, ms: number): boolean =>
	// a smaller count: the container was started anew
	now.cpuUs < before.cpuUs ||
	(now.cpuUs - before.cpuUs) / 1000 >= ms * BUSY_SHARE ||
	((now.ioBytes - before.ioBytes) * 1000) / ms >= BUSY_BYTES_PER_SEC;

const groupOf = async (id: string): Promise<string | null> => {
	const whole = json<{ Id: string }>(
		await api('GET', `/containers/${encodeURIComponent(id)}/json`, undefined, 15_000)
	).Id;
	return containerGroups().find((g) => g.id === whole)?.dir ?? null;
};

/**
 * Calls `onWork` at every look that finds more of `fed` or a container that worked since the last
 * one. What cannot be read counts as work: nothing is ended for want of knowing.
 */
export function watchWork(
	id: string,
	fed: () => number,
	onWork: () => void,
	everyMs: number,
	read: () => Promise<Work | null> = async () => {
		const dir = await groupOf(id);
		return dir ? readWork(dir) : null;
	}
): () => void {
	let bytes = 0;
	let last: { work: Work; at: number } | null = null;
	let over = false;
	let timer: NodeJS.Timeout;
	const look = async (): Promise<void> => {
		const work = await read().catch(() => null);
		const at = performance.now();
		const more = fed();
		if (over) return;
		if (more > bytes || !work || !last || worked(last.work, work, at - last.at)) onWork();
		bytes = more;
		last = work && { work, at };
		next();
	};
	const next = (): void => {
		timer = setTimeout(() => void look(), everyMs);
		timer.unref();
	};
	next();
	return () => {
		over = true;
		clearTimeout(timer);
	};
}
