// An update restarts the panel, and with it everything that runs as a job of it: a backup, a deploy
// or a load of a database was cut in the middle. An update asked for meanwhile waits for its turn.
import { setTimeout as sleep } from 'node:timers/promises';
import { jobLabel, PANEL_WAIT_KIND } from '#lib/jobs.js';
import { listJobs, startJob, type Job } from '#lib/server/platform/jobs.js';
import * as m from '#lib/paraglide/messages.js';

/** What an update would cut now, by kind. */
export const runningWork = (): string[] =>
	listJobs()
		.filter((j) => j.status === 'running' && j.kind !== PANEL_WAIT_KIND)
		.map((j) => j.kind);

/** Longer than any backup ought to take; an update asked for that long ago is asked for again. */
const WAIT_MAX_MS = 12 * 3600_000;

/** Runs `start` once nothing else does. The wait can be stopped; the update then never begins. */
export function afterRunningWork(
	start: () => Promise<{ id: string }>,
	{ everyMs = 2000, maxMs = WAIT_MAX_MS }: { everyMs?: number; maxMs?: number } = {}
): Job {
	return startJob(
		PANEL_WAIT_KIND,
		async (emit, signal) => {
			const until = Date.now() + maxMs;
			let said = '';
			for (;;) {
				const names = [...new Set(runningWork().map(jobLabel))].join(', ');
				if (!names) break;
				if (names !== said) emit(m.selfupdate_waiting({ jobs: names }));
				said = names;
				if (Date.now() >= until) throw new Error(m.selfupdate_wait_too_long());
				await sleep(everyMs, undefined, { signal });
			}
			signal.throwIfAborted();
			const { id } = await start();
			emit(m.selfupdate_wait_over());
			return { updateId: id };
		},
		{ exclusive: true, cancellable: true }
	);
}
