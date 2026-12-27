// What a plan of backups and a line of their history look like; every module of the folder uses them.
import type { backupRun } from '#lib/server/db/schema.js';
import type { SettingValue } from '#lib/server/settings.js';

export type BackupPlan = SettingValue<'backup_plan'>;
export type BackupRunRow = typeof backupRun.$inferSelect;
