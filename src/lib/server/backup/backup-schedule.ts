// When backups and checks run by themselves, and which repository has had no good one for too long.
import { STALE_HOURS, staleHours } from '#lib/backups.js';
import { runCheck } from '#lib/server/backup/backup-check.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { backupHooks, getPlan } from '#lib/server/backup/backup-selection.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { backupRun, setting } from '#lib/server/db/schema.js';
import { fire } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { hoursBetween, isValidCron, parseCron } from '#lib/server/platform/cron.js';
import { untilDone } from '#lib/server/platform/jobs.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

/** How long the plan may go without a good backup before it is late. */
export function planStaleHours(db: Db = getDb()): number {
	const { cron } = getPlan(db);
	return staleHours(isValidCron(cron) ? hoursBetween(parseCron(cron)) : null);
}

/**
 * The repositories the plan backs up to, with their last good backup (a warning counts: the copy is
 * there). `since`: a new repository, or a plan just turned on, gets its time first.
 */
export function scheduledRepos(db: Db = getDb()): {
	staleHours: number;
	repos: {
		id: string;
		name: string;
		lastGoodAt: string | null;
		since: string;
		/** A later backup saved a part of the plan only. */
		partialAt?: string | null;
	}[];
} {
	if (!getPlan(db).enabled) return { staleHours: STALE_HOURS, repos: [] };
	const planAt =
		db.select({ at: setting.updatedAt }).from(setting).where(eq(setting.key, 'backup_plan')).get()
			?.at ?? '';
	return {
		staleHours: planStaleHours(db),
		repos: listRepos(db)
			.filter((r) => r.scheduled)
			.map((r) => {
				const good = lastGoodAt(r.id, db);
				return {
					id: r.id,
					name: r.name,
					since: r.createdAt > planAt ? r.createdAt : planAt,
					lastGoodAt: good,
					partialAt: lastPartialAt(r.id, good, db)
				};
			})
	};
}

/**
 * When the last good backup to a repository began (a warning counts: the copy is there). A whole
 * backup by its own outcome; a file part only where the history has no whole backup for it (from
 * before they were written down). Audit 2026-12-23: every good file part counted, so the backup of
 * one stack before a store update, or a backup stopped after its files, kept the plan "on time".
 */
export const lastGoodAt = (repoId: string, db: Db = getDb()): string | null =>
	db
		.select({ at: backupRun.startedAt })
		.from(backupRun)
		.where(
			and(
				eq(backupRun.repoId, repoId),
				or(
					eq(backupRun.kind, 'backup'),
					and(eq(backupRun.kind, 'files'), isNull(backupRun.parentId))
				),
				inArray(backupRun.status, ['ok', 'warning'])
			)
		)
		.orderBy(desc(backupRun.id))
		.limit(1)
		.get()?.at ?? null;

/** When the newest backup to a repository that saved only a part of the plan began, if after `since`. */
export const lastPartialAt = (
	repoId: string,
	since: string | null,
	db: Db = getDb()
): string | null => {
	const at =
		db
			.select({ at: backupRun.startedAt })
			.from(backupRun)
			.where(
				and(
					eq(backupRun.repoId, repoId),
					eq(backupRun.kind, 'backup'),
					eq(backupRun.status, 'partial')
				)
			)
			.orderBy(desc(backupRun.id))
			.limit(1)
			.get()?.at ?? null;
	return at !== null && (since === null || at > since) ? at : null;
};

/**
 * A scheduled backup that ends before its run was written down (another one running, the line full,
 * the repository gone) leaves nothing in the list: it is told here. One that got further tells its
 * own end.
 */
async function tellingWhenNotStarted(run: () => Promise<unknown>, db: Db): Promise<unknown> {
	const newest = () =>
		db.select({ id: backupRun.id }).from(backupRun).orderBy(desc(backupRun.id)).limit(1).get()?.id;
	const before = newest();
	try {
		return await run();
	} catch (e) {
		if (newest() === before)
			fire(
				'schedule.failed',
				'backup',
				{
					severity: 'critical',
					title: say('backup_not_started'),
					body: errMessage(e)
				},
				{ db }
			);
		throw e;
	}
}

// ---- schedule ----------------------------------------------------------------------------------
export function registerSchedules(db: Db = getDb()): void {
	const plan = getPlan(db);
	const configured = listRepos(db).some((r) => r.scheduled);
	// the run is written down as done when the job ends, as failed when it fails or cannot start
	// (another backup running, the heavy line full): not when it was handed to the job line
	// a backup cut short is not started again on its own: the admin is told and decides
	schedule(
		'backup',
		plan.enabled && configured ? plan.cron : '',
		() => tellingWhenNotStarted(() => untilDone(() => runBackup('schedule', { db })), db),
		{ rerun: false }
	);
	schedule('backup.check', plan.enabled && configured && plan.checkCron ? plan.checkCron : '', () =>
		untilDone(() => runCheck('schedule', { db }))
	);
}

backupHooks.planned.push(registerSchedules);
