// Nightly cleanup of the panel's own records: notification events, the delivery history, the audit
// log, login attempts, backup run records and metric samples. The limits come from the
// `maintenance` setting; the Settings › Maintenance tab shows the counts and prunes on demand.
import { agent } from '#lib/server/agent/client.js';
import { renewFilter } from '#lib/server/caddy/filter.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { pruneExpiredSessions } from '#lib/server/auth/sessions.js';
import { noteNewerRuntimes } from '#lib/server/apps/app-runtime.js';
import { sweepAppCaches } from '#lib/server/apps/app-caches.js';
import { sweepDeployUploads } from '#lib/server/apps/deploy-jobs.js';
import { keepReserve } from '#lib/server/db/reserve.js';
import { removeLeftovers } from '#lib/server/docker/container-swap.js';
import { syncRegistriesIfDue } from '#lib/server/docker/registry-accounts.js';
import { pruneUsage } from '#lib/server/host/usage.js';
import { careForDb } from '#lib/server/db/care.js';
import { sweepRestoreFolders } from '#lib/server/backup/restore-folders.js';
import { sweepViews } from '#lib/server/backup/archive.js';
import { pruneRecords } from '#lib/server/panel/records.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { pruneSelf } from '#lib/server/panel/self.js';
import { sweepSiteLeftovers } from '#lib/server/sites/site-leftovers.js';
import { applyLogLimits, trimLogs, type LogTrim } from '#lib/server/panel/log-maintenance.js';
import { getNightly } from '#lib/server/platform/maintenance-settings.js';
import { finishRemovals, refreshMail } from '#lib/server/mail/edit.js';
import { measureMailNightly } from '#lib/server/mail/measure.js';
import { settleRemoval } from '#lib/server/mail/dns-undo.js';
import { syncMailCert } from '#lib/server/mail/service.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { runSteps } from '#lib/server/platform/steps.js';
import { dailyCron, RECORD_KINDS, type RecordKind } from '#lib/maintenance.js';

/** Every kind in turn; a failing one does not stop the others and is named in `failed`. */
export async function runMaintenance(
	db: Db = getDb(),
	now = new Date(),
	failed: string[] = []
): Promise<Record<RecordKind, number>> {
	const out = {} as Record<RecordKind, number>;
	for (const kind of RECORD_KINDS) {
		try {
			out[kind] = await pruneRecords(kind, db, now);
		} catch (err) {
			out[kind] = 0;
			failed.push(`${kind}: ${(err as Error).message}`);
			log.warn({ kind, err: (err as Error).message }, 'maintenance prune failed');
		}
	}
	// the usage of apps and containers is kept as long as the metrics and is no kind of its own: its
	// hourly prune only logs a failure, so this is where one that lasts is told
	try {
		await pruneUsage(db, now);
	} catch (err) {
		failed.push(`usage: ${(err as Error).message}`);
		log.warn({ kind: 'usage', err: (err as Error).message }, 'maintenance prune failed');
	}
	return out;
}

/** Room in the panel's database for a full disk; looked at every five minutes, rarely written. */
export async function reserveNow(): Promise<void> {
	try {
		if (await keepReserve(getDb())) log.info('room in the panel database made for a full disk');
	} catch (err) {
		log.warn({ err: (err as Error).message }, 'room in the panel database not made');
	}
}

/**
 * The nightly run: database records, then the log files through the agent. Called again after its
 * time changed.
 */
export function registerMaintenance(db: Db = getDb()): void {
	schedule('panel.reserve', '*/5 * * * *', reserveNow, { light: true });
	// Each step caught its own error and wrote a line: a step that failed every night (records
	// that are never pruned, logs that are never cut) was told to nobody. Every
	// step still runs; the run fails at its end with the names of those that did, and the
	// scheduler tells after a few nights in a row.
	schedule('maintenance.prune', dailyCron(getNightly(db).maintenance), () =>
		runSteps(nightlySteps())
	);
	// the mail server reads its own copy of the certificate Caddy renews
	schedule(
		'mail.cert',
		'17 * * * *',
		async () => {
			await finishRemovals(db);
			await settleRemoval(db);
			await syncMailCert(db);
			await refreshMail(db);
		},
		{ light: true }
	);
	// between two nights too: sizes only, and nothing is said while the agent is away
	schedule(
		'logs.size',
		'*/5 * * * *',
		() =>
			trimLogs().then(sayTrim, (err: unknown) =>
				log.debug({ err: (err as Error).message }, 'log sizes not looked at')
			),
		{ light: true }
	);
}
/** The steps of the nightly run, in their order. */
export function nightlySteps(): Record<string, () => unknown> {
	return {
		records: async () => {
			const failed: string[] = [];
			const r = await runMaintenance(getDb(), new Date(), failed);
			if (Object.values(r).some((n) => n > 0)) log.info(r, 'maintenance prune');
			if (failed.length) throw new Error(failed.join('; '));
		},
		// copies of the panel database made to look into a backup: a week is kept
		'backup-views': () => {
			const views = sweepViews();
			if (views > 0) log.info({ views }, 'prepared backup copies dropped');
		},
		// what the package managers keep in the folders of the apps, above the limit
		'app-caches': async () => {
			const r = await sweepAppCaches();
			if (r.cleared > 0) log.info(r, 'caches of package managers emptied');
		},
		// a blocklist or a changed DNS record is noticed without anybody asking
		'mail-score': () => measureMailNightly(),
		// Caddy with the request limit and the firewall: a newer build, or one a site misses
		'caddy-filter': () => renewFilter(applyCaddy),
		// newer releases of the installed Node versions, for the list of versions
		runtimes: () => noteNewerRuntimes(),
		// opened backups: half ones go, whole ones no record knows are listed again
		'opened-backups': async () => {
			const r = await sweepRestoreFolders();
			if (r.removed.length + r.adopted.length > 0) log.info(r, 'opened backups put in order');
		},
		// the logs of requests by age: Caddy turns them over by size alone
		'visit-logs': async () => {
			const r = await agent.call('caddy.logs.age', {}, { timeoutMs: 600_000 });
			if (r.failed.length) throw new Error(r.failed.join('; '));
		},
		'site-leftovers': async () => {
			const r = await sweepSiteLeftovers();
			if (r.removed.length + r.failed.length > 0) log.info(r, 'files of deleted sites');
		},
		// archives that were uploaded for a deploy that never took them
		'deploy-uploads': async () => {
			const n = await sweepDeployUploads();
			if (n > 0) log.info({ files: n }, 'deploy archives nothing waits for removed');
		},
		// the panel's own minute rows: a week is kept
		'self-samples': () => pruneSelf(),
		sessions: () => {
			const n = pruneExpiredSessions();
			if (n > 0) log.info({ sessions: n }, 'sessions past their end removed');
		},
		database: async () => {
			const care = await careForDb(getDb(), new Date(), {
				busyNights: getSetting('db_care')?.busyNights ?? 0
			});
			// the times are kept for the Server page: a step that held the event loop long is seen
			setSetting('db_care', { at: new Date().toISOString(), ...care });
			log.info(care, 'maintenance database');
		},
		// the care emptied the write-ahead log
		reserve: () => reserveNow(),
		// old containers a replacement left behind; the panel's start does the same
		'old-containers': () => removeLeftovers(),
		// registry accounts a failed change may have left different on the agent; the start does too
		'registry-accounts': () => syncRegistriesIfDue(),
		logs: async () => {
			const l = await applyLogLimits();
			sayTrim(l);
			if (l.skipped)
				log.warn({ apps: l.skipped }, 'maintenance: logs of apps left alone, unsafe log folder');
		}
	};
}
function sayTrim(l: LogTrim): void {
	if (l.rotated > 0 || l.truncated > 0) log.info(l, 'logs above their limit were cut');
	if (l.emptied) log.warn({ files: l.emptied }, 'logs emptied without a copy: no room for one');
	if (l.failed) log.warn({ files: l.failed }, 'logs that could not be limited');
}
