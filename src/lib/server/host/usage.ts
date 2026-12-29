// CPU and memory over time of what runs on the server (hosted apps, Docker containers): one sample
// a minute, rolled into 15-minute averages for the week view. Every kind uses the same table, the
// same rollup and the same retention; only what is sampled differs (app-usage.ts, container-usage.ts).
import { log } from '#lib/server/log.js';
import { newestBehindClock } from '#lib/server/db/ahead-of-clock.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { usageSample } from '#lib/server/db/schema.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import type { UsageRange } from '#lib/app-usage.js';

export type UsageKind = (typeof usageSample.$inferSelect)['kind'];
export type UsagePoint = { at: string; cpu: number; mem: number };
export type Sample = { target: string; cpuPct: number; memBytes: number };

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
/**
 * Minute samples are kept two days; the 15-minute ones as long as the server metrics, but no longer
 * than the longest range shows: there is a row for each app and container.
 */
const KEEP_MINUTES_MS = 2 * 86_400_000;
const KEEP_QUARTERS_DAYS = 30;

const RANGE: Record<UsageRange, { bucket: '1m' | '15m'; ms: number }> = {
	'1h': { bucket: '1m', ms: 3_600_000 },
	'24h': { bucket: '1m', ms: 86_400_000 },
	'7d': { bucket: '15m', ms: 7 * 86_400_000 },
	'30d': { bucket: '15m', ms: 30 * 86_400_000 }
};

/** Rows per INSERT or DELETE: big writes go in slices, so one never holds the database long. */
export const WRITE_CHUNK = 500;

/** Stores one minute sample per running target. */
export function storeSamples(
	kind: UsageKind,
	samples: readonly Sample[],
	at: Date,
	db: Db = getDb()
): void {
	if (samples.length === 0) return;
	const iso = new Date(Math.floor(at.getTime() / MINUTE) * MINUTE).toISOString();
	for (let i = 0; i < samples.length; i += WRITE_CHUNK)
		db.insert(usageSample)
			.values(
				samples
					.slice(i, i + WRITE_CHUNK)
					.map((s) => ({ ...s, kind, bucket: '1m' as const, at: iso }))
			)
			.run();
}

/** The quarter hour an ISO minute (`…THH:MM:00.000Z`) falls in, computed by SQLite. */
const quarterOf = sql`substr(${usageSample.at}, 1, 14) || printf('%02d', (cast(substr(${usageSample.at}, 15, 2) as integer) / 15) * 15) || ':00.000Z'`;

/**
 * Averages every finished quarter hour that has no 15-minute row yet, then removes what is past
 * its retention. Runs each minute; only the first minute of a quarter finds work. The averaging is
 * one INSERT … SELECT … GROUP BY inside SQLite: no sample passes through the panel's memory, however
 * many apps and containers there are.
 */
export function rollup(db: Db = getDb(), now = new Date()): void {
	const current = Math.floor(now.getTime() / QUARTER) * QUARTER;
	const last = newestBehindClock(
		db,
		'usage 15m',
		() =>
			db
				.select({ at: usageSample.at })
				.from(usageSample)
				.where(eq(usageSample.bucket, '15m'))
				.orderBy(desc(usageSample.at))
				.limit(1)
				.get()?.at,
		[{ table: usageSample, at: usageSample.at }],
		now.getTime(),
		QUARTER
	);
	const from = last ? Date.parse(last) + QUARTER : current - 2 * KEEP_MINUTES_MS;
	if (from < current)
		db.run(sql`
			INSERT INTO ${usageSample} (kind, target, bucket, at, cpu_pct, mem_bytes)
			SELECT kind, target, '15m', ${quarterOf} AS q, avg(cpu_pct), cast(round(avg(mem_bytes)) AS integer)
			FROM ${usageSample}
			WHERE bucket = '1m' AND at >= ${new Date(from).toISOString()} AND at < ${new Date(current).toISOString()}
			GROUP BY kind, target, q`);
	// what is kept is counted in days: once an hour, not at every look
	if (now.getTime() - lastPrune >= 3600_000 || now.getTime() < lastPrune) {
		lastPrune = now.getTime();
		void pruneUsage(db, now).catch((err: unknown) => log.warn({ err }, 'usage prune failed'));
	}
}
let lastPrune = 0;

/** Removes what is past its retention, in slices (a server that was off for days has a backlog). */
export async function pruneUsage(db: Db = getDb(), now = new Date()): Promise<void> {
	const days = Math.min(getMaintenance(db).metricsDays, KEEP_QUARTERS_DAYS);
	const older = (bucket: '1m' | '15m', ms: number) =>
		deleteInChunks(
			db,
			usageSample,
			and(
				eq(usageSample.bucket, bucket),
				lt(usageSample.at, new Date(now.getTime() - ms).toISOString())
			)!
		);
	await older('1m', KEEP_MINUTES_MS);
	await older('15m', days * 86_400_000);
}

/** Written out: SQLite takes the index of the quarters only for a condition it can read. */
const quarters = sql`${usageSample.bucket} = '15m'`;

export function usageHistory(
	kind: UsageKind,
	target: string,
	range: UsageRange,
	db: Db = getDb(),
	now = new Date()
): UsagePoint[] {
	const { bucket, ms } = RANGE[range];
	if (bucket === '1m') return minuteHistory(kind, target, now.getTime() - ms, now.getTime(), db);
	// a month: averaged per hour, as the server's charts are
	const at =
		range === '30d'
			? sql<string>`substr(${usageSample.at}, 1, 13) || ':00:00.000Z'`
			: sql<string>`${usageSample.at}`;
	return db
		.select({
			at,
			cpu: sql<number>`avg(${usageSample.cpuPct})`,
			mem: sql<number>`cast(round(avg(${usageSample.memBytes})) AS integer)`
		})
		.from(usageSample)
		.where(
			and(
				eq(usageSample.kind, kind),
				eq(usageSample.target, target),
				quarters,
				gte(usageSample.at, new Date(now.getTime() - ms).toISOString())
			)
		)
		.groupBy(at)
		.orderBy(at)
		.all()
		.map((r) => ({ at: r.at, cpu: Math.round(r.cpu * 10) / 10, mem: r.mem }));
}

/**
 * The minutes of one target, each looked up by its time: the index leads with the time (a row a
 * minute for each target then lands on one page of it), and a range read passed every target of the
 * day. With 500 containers that was 46 ms, now 2.5; an index by target would be written every minute.
 */
function minuteHistory(
	kind: UsageKind,
	target: string,
	since: number,
	until: number,
	db: Db
): UsagePoint[] {
	const first = new Date(Math.ceil(since / MINUTE) * MINUTE).toISOString();
	const last = new Date(until).toISOString();
	return db
		.all<UsagePoint>(
			sql`
			WITH RECURSIVE minute(at) AS (
				SELECT ${first} WHERE ${first} <= ${last}
				UNION ALL
				SELECT strftime('%Y-%m-%dT%H:%M:00.000Z', at, '+1 minute') FROM minute
				WHERE strftime('%Y-%m-%dT%H:%M:00.000Z', at, '+1 minute') <= ${last}
			)
			SELECT s.at AS at, avg(s.cpu_pct) AS cpu, cast(round(avg(s.mem_bytes)) AS integer) AS mem
			FROM minute CROSS JOIN ${usageSample} AS s
			WHERE s.bucket = '1m' AND s.at = minute.at AND s.kind = ${kind} AND s.target = ${target}
			GROUP BY s.at ORDER BY s.at`
		)
		.map((r) => ({ at: r.at, cpu: Math.round(r.cpu * 10) / 10, mem: r.mem }));
}

/** The memory of each target's minute samples since `since`, oldest first, in one query. */
export function recentMemory(
	kind: UsageKind,
	targets: readonly string[],
	since: string,
	db: Db = getDb()
): Map<string, number[]> {
	const out = new Map<string, number[]>();
	const rows = db
		.select({ target: usageSample.target, mem: usageSample.memBytes })
		.from(usageSample)
		.where(
			and(
				eq(usageSample.kind, kind),
				inArray(usageSample.target, [...targets]),
				eq(usageSample.bucket, '1m'),
				gte(usageSample.at, since)
			)
		)
		.orderBy(usageSample.at)
		.all();
	for (const r of rows) out.set(r.target, [...(out.get(r.target) ?? []), r.mem]);
	return out;
}

/** Forgets the history of a target that is gone (an app deleted, a container removed). */
export function removeUsage(kind: UsageKind, target: string, db: Db = getDb()): void {
	db.delete(usageSample)
		.where(and(eq(usageSample.kind, kind), eq(usageSample.target, target)))
		.run();
}
