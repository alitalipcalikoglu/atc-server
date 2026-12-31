// An update restarts the panel, and with it everything that runs as a job of it: a backup, a deploy
// or a load of a database was cut in the middle. An update asked for meanwhile waits for its turn.
import { setTimeout as sleep } from 'node:timers/promises';
import { jobLabel, PANEL_WAIT_KIND } from '#lib/jobs.js';
import { listJobs, startJob, type Job } from '#lib/server/platform/jobs.js';
import {
	changesUnderWay,
	closedToNewWork,
	closeToNewWork,
	openToNewWork
} from '#lib/server/platform/new-work.js';
import { databasesHeld } from '#lib/server/databases/holds.js';
import { updateStatus } from '#lib/server/panel/updates.js';
import * as m from '#lib/paraglide/messages.js';

/**
 * What an update or a restart would cut now, in words. `asking`: the question comes from a form,
 * whose own request is no work to be cut.
 */
export function runningWork({ asking = false } = {}): string[] {
	const names = listJobs()
		.filter((j) => j.status === 'running' && j.kind !== PANEL_WAIT_KIND)
		.map((j) => jobLabel(j.kind));
	// a job on a database holds it: only what is no job is named on its own
	if (!names.length && (changesUnderWay(asking ? 1 : 0) || databasesHeld()))
		names.push(m.selfupdate_changes());
	return [...new Set(names)];
}

type Start = () => Promise<{ id: string }>;
/**
 * How often the update is asked for its end: `ms` at first, `slowMs` after `silent` questions in a
 * row without an answer. `unknown`: so many times in a row the agent must say that it knows of no
 * such update and that none runs.
 */
export const endWatch = { ms: 1000, slowMs: 10_000, silent: 120, unknown: 10 };

/**
 * The update restarts the panel; one that failed or was taken back leaves it, and work goes on. No
 * answer is no end, however long it lasts: the agent restarts as well, and a slow update would cut
 * what began meanwhile. Without the agent hardly any work could be done anyway.
 */
async function openAfter(id: string, status: typeof updateStatus): Promise<void> {
	for (let silent = 0, unknown = 0; ;) {
		await sleep(silent < endWatch.silent ? endWatch.ms : endWatch.slowMs, undefined, {
			ref: false
		});
		const st = await status(id).catch(() => null);
		silent = st ? 0 : silent + 1;
		unknown = st?.status === 'unknown' ? unknown + 1 : 0;
		if (st && st.status !== 'running' && (st.status !== 'unknown' || unknown >= endWatch.unknown))
			break;
	}
	openToNewWork();
}

/** Starts an update; from this moment on nothing begins that it would cut. */
export async function beginUpdate(start: Start, status = updateStatus): Promise<{ id: string }> {
	const already = closedToNewWork();
	closeToNewWork();
	try {
		const started = await start();
		void openAfter(started.id, status);
		return started;
	} catch (e) {
		// refused because another update runs: that one keeps the panel closed
		if (!already) openToNewWork();
		throw e;
	}
}

/** Longer than any backup ought to take; an update asked for that long ago is asked for again. */
const WAIT_MAX_MS = 12 * 3600_000;

/** Runs `start` once nothing else does. The wait can be stopped; the update then never begins. */
export function afterRunningWork(
	start: Start,
	{ everyMs = 2000, maxMs = WAIT_MAX_MS }: { everyMs?: number; maxMs?: number } = {}
): Job {
	return startJob(
		PANEL_WAIT_KIND,
		async (emit, signal) => {
			const until = Date.now() + maxMs;
			let said = '';
			for (;;) {
				const names = runningWork().join(', ');
				if (!names) break;
				if (names !== said) emit(m.selfupdate_waiting({ jobs: names }));
				said = names;
				if (Date.now() >= until) throw new Error(m.selfupdate_wait_too_long());
				await sleep(everyMs, undefined, { signal });
			}
			signal.throwIfAborted();
			// in the same turn as the look above: nothing gets in between
			const { id } = await beginUpdate(start);
			emit(m.selfupdate_wait_over());
			return { updateId: id };
		},
		{ exclusive: true, cancellable: true }
	);
}
