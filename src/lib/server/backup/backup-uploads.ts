// A repository on a remote disk that rclone mounts is written to a cache on this server first; the
// upload goes on after restic has ended. A backup is on the remote disk only when nothing waits
// there any more: until then it is on this server alone, which is what it was made to survive
// (audit 2026-12-23).
import { diskMount } from '#lib/remote-disks.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { remoteDisks } from '#lib/server/host/remote-disks.js';
import type { Db } from '#lib/server/db/index.js';
import type { ResticRepo } from '#lib/shared/agent/ops.js';

/** The remote disk the repository lies on; null for a disk of the server itself or another kind. */
export function remoteDiskOf(spec: ResticRepo, db?: Db): string | null {
	if (spec.kind !== 'local' || !spec.mount) return null;
	return remoteDisks(db).find((d) => diskMount(d.name) === spec.mount)?.name ?? null;
}

export const uploadTiming = {
	/** How often the disk is asked. */
	lookMs: 10_000,
	/** No file fewer for this long: the upload does not go on (quota, permission, no connection). */
	stallMs: 10 * 60_000,
	/** However it goes on, a backup does not wait longer than this. */
	maxMs: 6 * 3_600_000
};

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve, reject) => {
		const done = () => {
			clearTimeout(timer);
			reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', done);
			resolve();
		}, ms);
		signal.addEventListener('abort', done, { once: true });
	});

/**
 * Waits until the remote disk has taken all that was written to it. Returns how many files still
 * wait on this server when it gave up: none came through for `stallMs`, or the whole took
 * `maxMs`. A disk that cannot be asked counts as one file waiting: nobody knows.
 */
export async function uploadsLeft(
	disk: string,
	{
		a,
		signal,
		emit,
		now = () => Date.now(),
		wait = pause
	}: {
		a: AgentLike;
		signal: AbortSignal;
		emit: (line: string) => void;
		now?: () => number;
		wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	}
): Promise<number> {
	const began = now();
	let least = Infinity;
	let moved = began;
	let said = -Infinity;
	for (;;) {
		signal.throwIfAborted();
		const status = await a
			.call('remotedisk.status', { names: [disk], pending: true }, { timeoutMs: 60_000, signal })
			.then(
				(r) => r.disks.find((d) => d.name === disk) ?? null,
				() => null
			);
		const waiting =
			status?.state === 'connected' ? (status.pending ?? 1) : Math.max(status?.pending ?? 0, 1);
		if (waiting === 0) return 0;
		if (waiting < least) {
			least = waiting;
			moved = now();
		}
		if (now() - moved >= uploadTiming.stallMs || now() - began >= uploadTiming.maxMs)
			return waiting;
		if (now() - said >= 60_000) {
			emit(`waiting for the remote disk: ${waiting} files still to upload`);
			said = now();
		}
		await wait(uploadTiming.lookMs, signal);
	}
}
