// The scheduler's record of runs in the database: one row per task, updated in place (no history
// that grows), so a run the panel's end cut short is found on the next start.
import { eq, sql } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { scheduleState } from '#lib/server/db/schema.js';
import { fire } from '#lib/server/notify/events.js';
import type { Ledger } from '#lib/server/scheduler.js';

/** The error a run cut short by the panel stopping is left with. */
export const CUT_SHORT = 'cut short: the panel stopped while it ran';

export type ScheduleState = typeof scheduleState.$inferSelect;

export function dbLedger(db: Db = getDb()): Ledger {
	return {
		started(task, at) {
			const startedAt = at.toISOString();
			db.insert(scheduleState)
				.values({ task, status: 'running', startedAt, runs: 1 })
				.onConflictDoUpdate({
					target: scheduleState.task,
					set: {
						status: 'running',
						startedAt,
						finishedAt: null,
						error: null,
						runs: sql`${scheduleState.runs} + 1`
					}
				})
				.run();
		},
		finished(task, at, error) {
			db.update(scheduleState)
				.set({
					status: error === null ? 'ok' : 'failed',
					finishedAt: at.toISOString(),
					error: error === null ? null : error.slice(0, 500),
					...(error === null ? {} : { failures: sql`${scheduleState.failures} + 1` })
				})
				.where(eq(scheduleState.task, task))
				.run();
		},
		interrupted() {
			db.update(scheduleState)
				.set({ status: 'interrupted', interruptions: sql`${scheduleState.interruptions} + 1` })
				.where(eq(scheduleState.status, 'running'))
				.run();
			// marked now or at an earlier start that ended before the run was repeated or reported
			return db
				.select({ task: scheduleState.task })
				.from(scheduleState)
				.where(eq(scheduleState.status, 'interrupted'))
				.all()
				.map((r) => r.task);
		},
		cutShort(task) {
			fire(
				'schedule.interrupted',
				task,
				{
					severity: 'warning',
					title: `Scheduled task ${task} was cut short`,
					body: 'The panel stopped while it ran. It is not repeated on its own: start it again by hand.'
				},
				{ db }
			);
			// told: the next start does not report it again
			db.update(scheduleState)
				.set({
					status: 'failed',
					finishedAt: new Date().toISOString(),
					error: CUT_SHORT,
					failures: sql`${scheduleState.failures} + 1`
				})
				.where(eq(scheduleState.task, task))
				.run();
		}
	};
}

/** Every task's last run, for the Server page. */
export const scheduleStates = (db: Db = getDb()): ScheduleState[] =>
	db.select().from(scheduleState).all();
