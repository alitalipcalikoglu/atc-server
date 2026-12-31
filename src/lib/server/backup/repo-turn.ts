// // One piece of work at a time in each repository: restic would wait for its lock, and fail.
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';

/** One operation per repository at a time; the next one waits instead of failing on restic's lock. */
const queues = new Map<string, Promise<unknown>>();

/** An operation runs or waits on the repository (a backup, a restore, a check…). */
export const repoBusy = (id: string): boolean => queues.has(id);

const turns = new Map<string, number>();

/** How many operations were given to the repository; the same number twice: none came in between. */
export const repoTurns = (id: string): number => turns.get(id) ?? 0;

export async function inTurn<T>(
	repo: BackupRepo,
	emit: (line: string) => void,
	signal: AbortSignal,
	work: () => Promise<T>
): Promise<T> {
	turns.set(repo.id, repoTurns(repo.id) + 1);
	const before = queues.get(repo.id);
	const run = (async () => {
		if (before) {
			emit(`${repo.name}: waiting for the operation that is running on it`);
			await Promise.race([
				before,
				new Promise((done) => signal.addEventListener('abort', done, { once: true }))
			]);
		}
		signal.throwIfAborted();
		return work();
	})();
	const tail = Promise.allSettled([before, run]);
	queues.set(repo.id, tail);
	void tail.then(() => {
		if (queues.get(repo.id) === tail) queues.delete(repo.id);
	});
	return run;
}
