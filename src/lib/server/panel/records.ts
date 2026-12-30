// The panel's own records and how long they are kept: one entry per kind says which rows would go.
// The page counts by it and the clean-up removes by it: written twice, the page showed a number the
// clean-up did not remove.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { and, count, desc, eq, inArray, lt, lte, min, ne, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { countPrunableRuns, pruneRuns } from '#lib/server/backup/backup-runs.js';
import { DELETE_CHUNK, deleteInChunks } from '#lib/server/db/chunked.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	app,
	auditLog,
	backupRun,
	deploy,
	imageApp,
	loginAttempt,
	metricSample,
	notificationEvent,
	notificationOutbox,
	site,
	uptimeHour
} from '#lib/server/db/schema.js';
import { prune as pruneMetrics } from '#lib/server/host/metrics.js';
import { log } from '#lib/server/log.js';
import { flushGuests } from '#lib/server/platform/audit-guest.js';
import { auditSentTo, trimAudit } from '#lib/server/platform/audit.js';
import {
	getMaintenance,
	type MaintenanceSettings
} from '#lib/server/platform/maintenance-settings.js';
import { hoursCutoff } from '#lib/server/uptime/history.js';
import {
	DEPLOY_LOG_TAIL,
	DEPLOY_LOGS_WHOLE,
	RECORD_KINDS,
	RECORD_LIMITS,
	ROW_CAPS,
	type RecordKind
} from '#lib/maintenance.js';

export type RecordStatus = {
	kind: RecordKind;
	/** The configured limit (days or count). */
	limit: number;
	count: number;
	oldest: string | null;
	/** How many rows a prune would remove right now. */
	stale: number;
};

const cutoffOf = (now: Date, days: number) =>
	new Date(now.getTime() - days * 86_400_000).toISOString();

type Kept = {
	table: SQLiteTable;
	/** When a row was written. */
	at: SQLiteColumn;
	/** The rows that count as this kind; all of the table when left out. */
	within?: SQL;
	/** The rows past the limit: a condition, or how many there are. */
	stale: (limit: number, now: Date, db: Db) => SQL | number;
	/** Removes them another way than by the condition. */
	prune?: (limit: number, now: Date, db: Db) => number | Promise<number>;
	/** What goes besides, after the rows past the limit. */
	also?: (db: Db) => Promise<number>;
};

// open alerts and deliveries still to be sent never go
const settled = ne(notificationEvent.state, 'firing');
const sent = ne(notificationOutbox.status, 'pending');
const quarterHours = eq(metricSample.bucket, '15m');

const KEPT: Record<RecordKind, Kept> = {
	events: {
		table: notificationEvent,
		at: notificationEvent.firedAt,
		stale: (days, now) => and(settled, lt(notificationEvent.firedAt, cutoffOf(now, days)))!,
		also: (db) => capRows(db, notificationEvent, ROW_CAPS.events, settled, 'events')
	},
	outbox: {
		table: notificationOutbox,
		at: notificationOutbox.createdAt,
		stale: (days, now) => and(sent, lt(notificationOutbox.createdAt, cutoffOf(now, days)))!,
		also: (db) => capRows(db, notificationOutbox, ROW_CAPS.outbox, sent, 'outbox')
	},
	audit: {
		table: auditLog,
		at: auditLog.at,
		// what still waits for the log server elsewhere stays, however old: only the bound takes it
		stale: (days, now, db) => {
			const sent = auditSentTo(db);
			return and(
				lt(auditLog.at, cutoffOf(now, days)),
				sent === null ? undefined : lte(auditLog.id, sent)
			)!;
		},
		also: (db) => trimAudit(db)
	},
	loginAttempts: {
		table: loginAttempt,
		at: loginAttempt.at,
		stale: (days, now) => lt(loginAttempt.at, cutoffOf(now, days)),
		also: (db) => capRows(db, loginAttempt, ROW_CAPS.loginAttempts, sql`1`, 'loginAttempts')
	},
	backupRuns: {
		table: backupRun,
		at: backupRun.startedAt,
		stale: (keep, _now, db) => countPrunableRuns(db, keep),
		prune: (keep, _now, db) => pruneRuns(db, keep)
	},
	deploys: {
		table: deploy,
		at: deploy.startedAt,
		stale: (keep, _now, db) => staleDeployIds(keep, db).length,
		prune: pruneDeploys
	},
	metrics: {
		table: metricSample,
		at: metricSample.at,
		within: quarterHours,
		stale: (days, now) => and(quarterHours, lt(metricSample.at, cutoffOf(now, days)))!,
		// the finer samples too, each past its own time
		prune: (days, now, db) => pruneMetrics(db, now.getTime(), days)
	},
	uptime: {
		table: uptimeHour,
		at: uptimeHour.at,
		stale: (days, now) => lt(uptimeHour.at, hoursCutoff(days, now))
	}
};

const limitOf = (s: MaintenanceSettings, kind: RecordKind): number =>
	s[RECORD_LIMITS[kind].field as keyof MaintenanceSettings];

/** Counts, oldest timestamp and what a prune would remove, for every kind. */
export function recordStatus(db: Db = getDb(), now = new Date()): RecordStatus[] {
	const s = getMaintenance(db);
	const rows = (table: SQLiteTable, where?: SQL): number =>
		db.select({ n: count() }).from(table).where(where).get()?.n ?? 0;
	return RECORD_KINDS.map((kind) => {
		const { table, at, within, stale } = KEPT[kind];
		const limit = limitOf(s, kind);
		const past = stale(limit, now, db);
		return {
			kind,
			limit,
			count: rows(table, within),
			oldest: db
				.select({ at: min(at) })
				.from(table)
				.where(within)
				.get()?.at as string | null,
			stale: typeof past === 'number' ? past : rows(table, past)
		};
	});
}

/** Applies the configured limit of one kind; returns how many rows went. */
export async function pruneRecords(
	kind: RecordKind,
	db: Db = getDb(),
	now = new Date()
): Promise<number> {
	const { table, stale, prune, also } = KEPT[kind];
	const limit = limitOf(getMaintenance(db), kind);
	// what was counted for requests without a session is written before the old lines go
	if (kind === 'audit') flushGuests(now.getTime(), db);
	const past = prune ? await prune(limit, now, db) : stale(limit, now, db);
	const gone = typeof past === 'number' ? past : await deleteInChunks(db, table, past);
	return gone + ((await also?.(db)) ?? 0);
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
	// what was deployed to is gone: nothing shows these records, and a site made under the same
	// name later would get them as its own history
	const there = new Set([
		...db
			.select({ id: app.id })
			.from(app)
			.all()
			.map((r) => `app:${r.id}`),
		...db
			.select({ id: site.id })
			.from(site)
			.all()
			.map((r) => `site:${r.id}`),
		...db
			.select({ id: imageApp.stack })
			.from(imageApp)
			.all()
			.map((r) => `stack:${r.id}`)
	]);
	const stale: number[] = [];
	for (const [key, list] of byTarget) {
		list.sort(newestFirst);
		for (const r of there.has(key) ? list.slice(keep) : list) stale.push(r.id);
	}
	return stale;
}
const newestFirst = (a: { startedAt: string }, b: { startedAt: string }): number =>
	a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0;

/**
 * Keeps the newest `max` rows of a table limited by age, whatever their age; rows `spared` names
 * never go. Costs one look at the span of the ids while the table is within its bound.
 */
export async function capRows(
	db: Db,
	table: SQLiteTable,
	max: number,
	removable: SQL,
	kind: string
): Promise<number> {
	const span = db.get<{ lo: number | null; hi: number | null }>(
		sql`SELECT min(id) AS lo, max(id) AS hi FROM ${table}`
	);
	if (span?.lo == null || span.hi == null || span.hi - span.lo < max) return 0;
	const gone = await deleteInChunks(db, table, sql`id <= ${span.hi - max} AND ${removable}`);
	if (gone > 0)
		log.warn({ kind, rows: gone, max }, 'more records than are kept: the oldest were removed');
	return gone;
}

/**
 * The logs of the deploys before the newest few of each app and site keep only their end. A log
 * may be 512 KB and 50 are kept for each target (1000 at most): hundreds of megabytes in the
 * database, in its nightly copy and in every backup. Returns how many were cut.
 */
export async function trimDeployLogs(db: Db = getDb()): Promise<number> {
	const rows = db
		.select({
			id: deploy.id,
			targetKind: deploy.targetKind,
			targetId: deploy.targetId,
			startedAt: deploy.startedAt
		})
		.from(deploy)
		.where(and(ne(deploy.status, 'running'), sql`length(${deploy.log}) > ${DEPLOY_LOG_TAIL + 512}`))
		.all();
	if (rows.length === 0) return 0;
	// the newest few of each target, long or short, stay whole
	const whole = new Set<number>();
	const targets = new Set(rows.map((r) => `${r.targetKind}:${r.targetId}`));
	for (const key of targets) {
		const [kind, ...id] = key.split(':');
		for (const r of db
			.select({ id: deploy.id })
			.from(deploy)
			.where(
				and(
					eq(deploy.targetKind, kind as 'app' | 'site' | 'stack'),
					eq(deploy.targetId, id.join(':'))
				)
			)
			.orderBy(desc(deploy.id))
			.limit(DEPLOY_LOGS_WHOLE)
			.all())
			whole.add(r.id);
	}
	let cut = 0;
	for (const r of rows) {
		if (whole.has(r.id)) continue;
		db.run(
			sql`UPDATE deploy SET log = ${DEPLOY_LOG_CUT} || substr(log, ${-DEPLOY_LOG_TAIL}) WHERE id = ${r.id}`
		);
		if (++cut % 20 === 0) await nextTurn();
	}
	return cut;
}
/** The first line of a log whose beginning the nightly run removed. */
export const DEPLOY_LOG_CUT =
	'[the beginning of this log was removed by the nightly maintenance; its end is kept]\n';

async function pruneDeploys(keep: number, _now: Date, db: Db): Promise<number> {
	await trimDeployLogs(db);
	const ids = staleDeployIds(keep, db);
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
