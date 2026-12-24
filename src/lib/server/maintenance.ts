// Nightly cleanup of the panel's own records: notification events, the delivery history, the audit
// log, login attempts, backup run records and metric samples. The limits come from the
// `maintenance` setting; the Settings › Maintenance tab shows the counts and prunes on demand.
import { sweepAppCaches } from '#lib/server/app-caches.js';
import { sweepDeployUploads } from '#lib/server/deploy-jobs.js';
import { keepReserve } from '#lib/server/db/reserve.js';
import { trimAudit } from '#lib/server/audit.js';
import { flushGuests } from '#lib/server/audit-guest.js';
import { removeLeftovers } from '#lib/server/container-swap.js';
import { syncRegistriesIfDue } from '#lib/server/registry-accounts.js';
import { hoursCutoff, pruneHours } from '#lib/server/uptime.js';
import { careForDb } from '#lib/server/db/care.js';
import { DELETE_CHUNK, deleteInChunks } from '#lib/server/db/chunked.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { and, count, eq, inArray, lt, min, ne } from 'drizzle-orm';
import { pruneLoginAttempts } from '#lib/server/auth/login.js';
import { pruneRuns, sweepRestoreFolders } from '#lib/server/backups.js';
import { sweepViews } from '#lib/server/archive.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	auditLog,
	backupRun,
	deploy,
	loginAttempt,
	metricSample,
	notificationEvent,
	notificationOutbox,
	uptimeHour
} from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { pruneSelf } from '#lib/server/self.js';
import { applyLogLimits } from '#lib/server/log-maintenance.js';
import {
	getMaintenance,
	getNightly,
	type MaintenanceSettings
} from '#lib/server/maintenance-settings.js';
import { prune as pruneMetrics } from '#lib/server/metrics.js';
import { pruneEvents, pruneOutbox } from '#lib/server/notify/events.js';
import { schedule } from '#lib/server/scheduler.js';
import { dailyCron, RECORD_KINDS, RECORD_LIMITS, type RecordKind } from '#lib/maintenance.js';

export { getMaintenance, DEFAULT_MAINTENANCE } from '#lib/server/maintenance-settings.js';

export type RecordStatus = {
	kind: RecordKind;
	/** The configured limit (days or count). */
	limit: number;
	count: number;
	oldest: string | null;
	/** How many rows a prune would remove right now. */
	stale: number;
};

const DAY = 86_400_000;
const cutoffOf = (now: Date, days: number) => new Date(now.getTime() - days * DAY).toISOString();

function limitOf(s: MaintenanceSettings, kind: RecordKind): number {
	return s[RECORD_LIMITS[kind].field as keyof MaintenanceSettings];
}

/** Counts, oldest timestamp and what a prune would remove, for every kind. */
export function recordStatus(db: Db = getDb(), now = new Date()): RecordStatus[] {
	const s = getMaintenance(db);
	const total = (c: number | undefined) => c ?? 0;
	return RECORD_KINDS.map((kind): RecordStatus => {
		const limit = limitOf(s, kind);
		const cutoff = cutoffOf(now, limit);
		switch (kind) {
			case 'events': {
				const all = db
					.select({ n: count(), oldest: min(notificationEvent.firedAt) })
					.from(notificationEvent)
					.get();
				const stale = db
					.select({ n: count() })
					.from(notificationEvent)
					.where(and(ne(notificationEvent.state, 'firing'), lt(notificationEvent.firedAt, cutoff)))
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
			case 'outbox': {
				const all = db
					.select({ n: count(), oldest: min(notificationOutbox.createdAt) })
					.from(notificationOutbox)
					.get();
				const stale = db
					.select({ n: count() })
					.from(notificationOutbox)
					.where(
						and(ne(notificationOutbox.status, 'pending'), lt(notificationOutbox.createdAt, cutoff))
					)
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
			case 'audit': {
				const all = db
					.select({ n: count(), oldest: min(auditLog.at) })
					.from(auditLog)
					.get();
				const stale = db.select({ n: count() }).from(auditLog).where(lt(auditLog.at, cutoff)).get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
			case 'loginAttempts': {
				const all = db
					.select({ n: count(), oldest: min(loginAttempt.at) })
					.from(loginAttempt)
					.get();
				const stale = db
					.select({ n: count() })
					.from(loginAttempt)
					.where(lt(loginAttempt.at, cutoff))
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
			case 'backupRuns': {
				const all = db
					.select({ n: count(), oldest: min(backupRun.startedAt) })
					.from(backupRun)
					.get();
				const n = total(all?.n);
				return {
					kind,
					limit,
					count: n,
					oldest: all?.oldest ?? null,
					stale: Math.max(0, n - limit)
				};
			}
			case 'deploys': {
				const all = db
					.select({ n: count(), oldest: min(deploy.startedAt) })
					.from(deploy)
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: staleDeployIds(limit, db).length
				};
			}
			case 'metrics': {
				const all = db
					.select({ n: count(), oldest: min(metricSample.at) })
					.from(metricSample)
					.where(eq(metricSample.bucket, '15m'))
					.get();
				const stale = db
					.select({ n: count() })
					.from(metricSample)
					.where(and(eq(metricSample.bucket, '15m'), lt(metricSample.at, cutoff)))
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
			case 'uptime': {
				const all = db
					.select({ n: count(), oldest: min(uptimeHour.at) })
					.from(uptimeHour)
					.get();
				const stale = db
					.select({ n: count() })
					.from(uptimeHour)
					.where(lt(uptimeHour.at, hoursCutoff(limit, now)))
					.get();
				return {
					kind,
					limit,
					count: total(all?.n),
					oldest: all?.oldest ?? null,
					stale: total(stale?.n)
				};
			}
		}
	});
}

/** Deploy records beyond the newest `keep` of each app or site (running ones never count). */
function staleDeployIds(keep: number, db: Db): number[] {
	const rows = db
		.select({
			id: deploy.id,
			targetKind: deploy.targetKind,
			targetId: deploy.targetId,
			startedAt: deploy.startedAt
		})
		.from(deploy)
		.where(ne(deploy.status, 'running'))
		.all();
	const byTarget = new Map<string, typeof rows>();
	for (const r of rows) {
		const key = `${r.targetKind}:${r.targetId}`;
		byTarget.set(key, [...(byTarget.get(key) ?? []), r]);
	}
	const stale: number[] = [];
	for (const list of byTarget.values()) {
		list.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
		for (const r of list.slice(keep)) stale.push(r.id);
	}
	return stale;
}

/** Applies the configured limit of one kind; returns how many rows went. */
export async function pruneRecords(
	kind: RecordKind,
	db: Db = getDb(),
	now = new Date()
): Promise<number> {
	const s = getMaintenance(db);
	const limit = limitOf(s, kind);
	switch (kind) {
		case 'events':
			return pruneEvents(limit, db, now);
		case 'outbox':
			return pruneOutbox(limit, db, now);
		case 'audit': {
			// what was counted for requests without a session is written before the old lines go
			flushGuests(now.getTime(), db);
			const old = await deleteInChunks(db, auditLog, lt(auditLog.at, cutoffOf(now, limit)));
			return old + (await trimAudit(db));
		}
		case 'loginAttempts':
			return pruneLoginAttempts(db, now.getTime(), limit);
		case 'backupRuns':
			return pruneRuns(db, limit);
		case 'deploys': {
			const ids = staleDeployIds(limit, db);
			let n = 0;
			// in slices: a long history never holds the database in one statement
			for (let i = 0; i < ids.length; i += DELETE_CHUNK) {
				n += db
					.delete(deploy)
					.where(inArray(deploy.id, ids.slice(i, i + DELETE_CHUNK)))
					.run().changes;
				await nextTurn();
			}
			return n;
		}
		case 'metrics':
			return pruneMetrics(db, now.getTime(), limit);
		case 'uptime':
			return pruneHours(limit, db, now);
	}
}

/** Every kind in turn; a failing one does not stop the others. */
export async function runMaintenance(
	db: Db = getDb(),
	now = new Date()
): Promise<Record<RecordKind, number>> {
	const out = {} as Record<RecordKind, number>;
	for (const kind of RECORD_KINDS) {
		try {
			out[kind] = await pruneRecords(kind, db, now);
		} catch (err) {
			out[kind] = 0;
			log.warn({ kind, err: (err as Error).message }, 'maintenance prune failed');
		}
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
	schedule('maintenance.prune', dailyCron(getNightly(db).maintenance), async () => {
		const r = await runMaintenance();
		if (Object.values(r).some((n) => n > 0)) log.info(r, 'maintenance prune');
		// copies of the panel database made to look into a backup: a week is kept
		try {
			const views = sweepViews();
			if (views > 0) log.info({ views }, 'prepared backup copies dropped');
		} catch (err) {
			log.warn({ err: (err as Error).message }, 'prepared backup copies not swept');
		}
		// what the package managers keep in the folders of the apps, above the limit
		await sweepAppCaches().then(
			(r) => r.cleared > 0 && log.info(r, 'caches of package managers emptied'),
			(err: unknown) => log.warn({ err: (err as Error).message }, 'app caches not looked at')
		);
		// opened backups: half ones go, whole ones no record knows are listed again
		await sweepRestoreFolders().then(
			(r) => r.removed.length + r.adopted.length > 0 && log.info(r, 'opened backups put in order'),
			(err: unknown) => log.warn({ err: (err as Error).message }, 'opened backups not looked at')
		);
		// archives that were uploaded for a deploy that never took them
		await sweepDeployUploads().then(
			(n) => n > 0 && log.info({ files: n }, 'deploy archives nothing waits for removed'),
			(err: unknown) => log.warn({ err: (err as Error).message }, 'deploy archives not swept')
		);
		// the panel's own minute rows: a week is kept
		await pruneSelf().catch((err: unknown) =>
			log.warn({ err: (err as Error).message }, 'self samples not pruned')
		);
		try {
			const care = await careForDb(getDb(), new Date(), {
				busyNights: getSetting('db_care')?.busyNights ?? 0
			});
			// the times are kept for the Server page: a step that held the event loop long is seen
			setSetting('db_care', { at: new Date().toISOString(), ...care });
			log.info(care, 'maintenance database');
		} catch (err) {
			log.warn({ err: (err as Error).message }, 'maintenance database skipped');
		}
		// the care emptied the write-ahead log
		await reserveNow();
		// old containers a replacement left behind; the panel's start does the same
		await removeLeftovers().catch((err: unknown) =>
			log.warn({ err: (err as Error).message }, 'maintenance old containers skipped')
		);
		// registry accounts a failed change may have left different on the agent; the start does too
		await syncRegistriesIfDue().catch((err: unknown) =>
			log.warn({ err: (err as Error).message }, 'maintenance registry accounts skipped')
		);
		try {
			const l = await applyLogLimits();
			if (l.rotated > 0 || l.truncated > 0) log.info(l, 'maintenance logs');
			if (l.skipped)
				log.warn({ apps: l.skipped }, 'maintenance: logs of apps left alone, unsafe log folder');
		} catch (err) {
			log.warn({ err: (err as Error).message }, 'maintenance logs skipped');
		}
	});
}
