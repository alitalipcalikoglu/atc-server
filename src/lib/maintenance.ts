// Record retention the Settings › Maintenance tab manages: which log-like tables the panel keeps,
// what unit their limit is in and the bounds of the inputs. Shared by the page and the server.
export const RECORD_KINDS = [
	'events',
	'outbox',
	'audit',
	'loginAttempts',
	'backupRuns',
	'deploys',
	'metrics',
	'uptime'
] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/** Field name of each kind in the `maintenance` setting, its unit and allowed range. */
export const RECORD_LIMITS: Record<
	RecordKind,
	{ field: string; unit: 'days' | 'count'; min: number; max: number; default: number }
> = {
	events: { field: 'eventsDays', unit: 'days', min: 7, max: 3650, default: 90 },
	outbox: { field: 'outboxDays', unit: 'days', min: 1, max: 365, default: 30 },
	audit: { field: 'auditDays', unit: 'days', min: 30, max: 3650, default: 365 },
	loginAttempts: { field: 'loginAttemptsDays', unit: 'days', min: 1, max: 365, default: 30 },
	backupRuns: { field: 'backupRuns', unit: 'count', min: 50, max: 10_000, default: 500 },
	deploys: { field: 'deploys', unit: 'count', min: 10, max: 1000, default: 50 },
	metrics: { field: 'metricsDays', unit: 'days', min: 7, max: 365, default: 30 },
	uptime: { field: 'uptimeDays', unit: 'days', min: 30, max: 365, default: 30 }
};

/** Lines of the audit log kept at most (the same bound trims it between two nightly runs). */
export const AUDIT_ROWS_MAX = 500_000;
/**
 * Rows kept at most of the kinds that are limited by age: a burst inside the age (a task that
 * reports every minute, an address that tries passwords for days) is not held by days alone. The
 * oldest go first. Open alerts and deliveries still to be sent are never counted out.
 */
export const ROW_CAPS = { events: 200_000, outbox: 200_000, loginAttempts: 100_000 } as const;
/** Deploy logs kept whole per app and site; older ones keep only their end. */
export const DEPLOY_LOGS_WHOLE = 5;
/** What is kept of an older deploy log: its end, where the outcome is. */
export const DEPLOY_LOG_TAIL = 16 * 1024;

/** Release folders kept per app and site: the live one and the one before it always stay. */
export const RELEASE_LIMIT = { field: 'appReleases', min: 2, max: 50, default: 5 } as const;
/**
 * What the package managers may keep in the folder of one app; above it the nightly run empties
 * the caches of that app.
 */
export const CACHE_LIMIT = { field: 'appCacheMb', min: 100, max: 102_400, default: 1024 } as const;

/** Log files outside the database: pm2 logs of hosted apps, container logs and the systemd journal. */
export const LOG_KINDS = ['apps', 'docker', 'journal'] as const;
export type LogKind = (typeof LOG_KINDS)[number];
/**
 * Everything the disk-use card can clear: the log files, the backup restore directories and the
 * cache of restic.
 */
export const DISK_KINDS = [...LOG_KINDS, 'restores', 'cache'] as const;
export type DiskKind = (typeof DISK_KINDS)[number];

export type LogField =
	'appLogsMaxMb' | 'appLogsKeep' | 'dockerLogsMaxMb' | 'journalDays' | 'journalMaxMb';
/** The log limits in the `maintenance` setting, grouped by the log they apply to. */
export const LOG_LIMITS: Record<
	LogKind,
	{ field: LogField; unit: 'mb' | 'count' | 'days'; min: number; max: number; default: number }[]
> = {
	apps: [
		{ field: 'appLogsMaxMb', unit: 'mb', min: 1, max: 2048, default: 50 },
		{ field: 'appLogsKeep', unit: 'count', min: 1, max: 52, default: 7 }
	],
	docker: [{ field: 'dockerLogsMaxMb', unit: 'mb', min: 1, max: 10_240, default: 100 }],
	journal: [
		{ field: 'journalDays', unit: 'days', min: 1, max: 3650, default: 30 },
		{ field: 'journalMaxMb', unit: 'mb', min: 64, max: 65_536, default: 1024 }
	]
};
export const MB = 1024 * 1024;

/** A time of the day, `HH:MM`. */
export const DAY_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The cron line that runs every day at `time`. */
export function dailyCron(time: string): string {
	const [hour, minute] = time.split(':').map(Number);
	return `${minute} ${hour} * * *`;
}
/** The panel's own daily jobs whose time Settings › Maintenance sets, as named in the `nightly` setting. */
export const NIGHTLY_JOBS = ['maintenance', 'updateCheck'] as const;
export type NightlyJob = (typeof NIGHTLY_JOBS)[number];
