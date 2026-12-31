// // The backup plan as it is stored, who is told when it changes, and when a repository is pruned.
import * as m from '#lib/paraglide/messages.js';
import { deleteRepo, getRepo, isDefaultRepo, updateRepo } from '#lib/server/backup/backup-repos.js';
import type { BackupPlan, BackupRunRow } from '#lib/server/backup/backup-types.js';
import { config } from '#lib/server/config.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { isValidCron } from '#lib/server/platform/cron.js';
import { getSetting, setSetting, settingSchemas } from '#lib/server/settings.js';

export const DEFAULT_PLAN: BackupPlan = settingSchemas.backup_plan.parse({});

/** Hooks other modules attach to: notifications, and the schedule that follows the plan. */
export const backupHooks: {
	finished: ((run: BackupRunRow) => void)[];
	planned: ((db: Db) => void)[];
} = { finished: [], planned: [] };

/** The plan or the repositories it runs for have changed. */
export const planChanged = (db: Db): void => backupHooks.planned.forEach((fn) => fn(db));

// ---- settings ----------------------------------------------------------------------------------
/** Forgets the connection; what is stored in the repository stays there. */
export function removeRepo(id: string, db: Db = getDb()): void {
	const repo = getRepo(id, db);
	if (repo && isDefaultRepo(repo.spec)) throw new Error(m.backup_error_default_repo());
	deleteRepo(id, db);
	planChanged(db);
}

export function scheduleRepo(id: string, scheduled: boolean, db: Db = getDb()): void {
	updateRepo(id, { scheduled }, db);
	planChanged(db);
}

/** The plan nobody saved yet: at the time answered during the installation, when it is one. */
export const firstPlan = (asked: string | undefined): BackupPlan =>
	asked && isValidCron(asked) ? { ...DEFAULT_PLAN, cron: asked.trim() } : DEFAULT_PLAN;

export function getPlan(db: Db = getDb()): BackupPlan {
	return getSetting('backup_plan', db) ?? firstPlan(config.BACKUP_CRON);
}

export function setPlan(plan: BackupPlan, db: Db = getDb()): void {
	setSetting('backup_plan', plan, db);
	planChanged(db);
}

/** Pruning a repository rewrites its packs: once a week is enough, `forget` runs every time. */
export const PRUNE_EVERY_MS = 7 * 86_400_000;

export function pruneDue(db: Db, repoId: string, now: Date): boolean {
	const last = getSetting('restic_pruned_at', db)?.[repoId];
	return !last || now.getTime() - Date.parse(last) >= PRUNE_EVERY_MS;
}

export function markPruned(db: Db, repoId: string, now: Date): void {
	setSetting(
		'restic_pruned_at',
		{ ...getSetting('restic_pruned_at', db), [repoId]: now.toISOString() },
		db
	);
}
