// Record retention the Settings › Maintenance tab manages: which log-like tables the panel keeps,
// what unit their limit is in and the bounds of the inputs. Shared by the page and the server.
export const RECORD_KINDS = [
	'events',
	'outbox',
	'audit',
	'loginAttempts',
	'backupRuns',
	'deploys',
	'metrics'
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
	metrics: { field: 'metricsDays', unit: 'days', min: 7, max: 365, default: 30 }
};

/** Log files outside the database: pm2 logs of hosted apps, container logs and the systemd journal. */
export const LOG_KINDS = ['apps', 'docker', 'journal'] as const;
export type LogKind = (typeof LOG_KINDS)[number];
/** Everything the disk-use card can clear: the log files plus the backup restore directories. */
export const DISK_KINDS = [...LOG_KINDS, 'restores'] as const;
export type DiskKind = (typeof DISK_KINDS)[number];

/** The log limits in the `maintenance` setting, grouped by the log they apply to. */
export const LOG_LIMITS: Record<
	LogKind,
	{ field: string; unit: 'mb' | 'count' | 'days'; min: number; max: number; default: number }[]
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

/** Minute of the day the nightly cleanup runs (shown on the tab). */
export const MAINTENANCE_CRON = '45 4 * * *';
export const MAINTENANCE_TIME = '04:45';
