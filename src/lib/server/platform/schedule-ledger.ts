// The scheduler's record of runs in the database: one row per task, updated in place (no history
// that grows), so a run the panel's end cut short is found on the next start.
import { say } from '#lib/server/notify/text.js';
import { eq, sql } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { scheduleState } from '#lib/server/db/schema.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { STUCK_HOURS, type Ledger } from '#lib/server/platform/scheduler.js';

/** The error a run cut short by the panel stopping is left with. */
export const CUT_SHORT = 'cut short: the panel stopped while it ran';

/** One failed minute mends itself; this many runs in a row do not. */
export const FAILURES_IN_A_ROW = 3;

export type ScheduleState = typeof scheduleState.$inferSelect;

export function dbLedger(db: Db = getDb()): Ledger {
	return {
		together: (work) => db.transaction(() => work()),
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
			const row = db
				.update(scheduleState)
				.set({
					status: error === null ? 'ok' : 'failed',
					finishedAt: at.toISOString(),
					error: error === null ? null : error.slice(0, 500),
					...(error === null
						? { failedInARow: 0 }
						: {
								failures: sql`${scheduleState.failures} + 1`,
								failedInARow: sql`${scheduleState.failedInARow} + 1`
							})
				})
				.where(eq(scheduleState.task, task))
				.returning({ inARow: scheduleState.failedInARow })
				.get();
			if (error === null) {
				const title = say('schedule_ok', { task });
				resolve('schedule.failed', task, { title }, { db });
				resolve('schedule.interrupted', task, { title }, { db });
				return;
			}
			// in the database: in memory a server restarted every day never got to the third (review)
			const n = row?.inARow ?? 1;
			// a backup tells its own failures, the first one already
			if (n >= FAILURES_IN_A_ROW && !task.startsWith('backup'))
				fire(
					'schedule.failed',
					task,
					{
						severity: 'warning',
						title: say('schedule_failed', { task, count: n }),
						body: error.slice(0, 500)
					},
					{ db }
				);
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
		stuck(task, since) {
			fire(
				'schedule.failed',
				task,
				{
					severity: 'warning',
					title: say('schedule_stuck', { task, hours: STUCK_HOURS }),
					body: say('schedule_stuck_body', { since: since.toISOString() })
				},
				{ db }
			);
		},
		cutShort(task) {
			fire(
				'schedule.interrupted',
				task,
				{
					severity: 'warning',
					title: say('schedule_cut', { task }),
					body: say('schedule_cut_body')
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
