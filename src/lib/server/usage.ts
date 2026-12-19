// CPU and memory over time of what runs on the server (hosted apps, Docker containers): one sample
// a minute, rolled into 15-minute averages for the week view. Every kind uses the same table, the
// same rollup and the same retention; only what is sampled differs (app-usage.ts, container-usage.ts).
import { and, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { usageSample } from '#lib/server/db/schema.js';
import { getMaintenance } from '#lib/server/maintenance-settings.js';
import type { UsageRange } from '#lib/app-usage.js';

export type UsageKind = (typeof usageSample.$inferSelect)['kind'];
export type UsagePoint = { at: string; cpu: number; mem: number };
export type Sample = { target: string; cpuPct: number; memBytes: number };

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
/** Minute samples are kept two days; the 15-minute ones as long as the server metrics. */
const KEEP_MINUTES_MS = 2 * 86_400_000;

const RANGE: Record<UsageRange, { bucket: '1m' | '15m'; ms: number }> = {
	'1h': { bucket: '1m', ms: 3_600_000 },
	'24h': { bucket: '1m', ms: 86_400_000 },
	'7d': { bucket: '15m', ms: 7 * 86_400_000 }
};

/** Stores one minute sample per running target. */
export function storeSamples(
	kind: UsageKind,
	samples: readonly Sample[],
	at: Date,
	db: Db = getDb()
): void {
	if (samples.length === 0) return;
	const iso = new Date(Math.floor(at.getTime() / MINUTE) * MINUTE).toISOString();
	db.insert(usageSample)
		.values(samples.map((s) => ({ ...s, kind, bucket: '1m' as const, at: iso })))
		.run();
}

/**
 * Averages every finished quarter hour that has no 15-minute row yet, then removes what is past
 * its retention. Runs each minute; only the first minute of a quarter finds work.
 */
export function rollup(db: Db = getDb(), now = new Date()): void {
	const current = Math.floor(now.getTime() / QUARTER) * QUARTER;
	const last = db
		.select({ at: usageSample.at })
		.from(usageSample)
		.where(eq(usageSample.bucket, '15m'))
		.orderBy(desc(usageSample.at))
		.limit(1)
		.get()?.at;
	const from = last ? Date.parse(last) + QUARTER : current - 2 * KEEP_MINUTES_MS;
	const rows = db
		.select()
		.from(usageSample)
		.where(
			and(
				eq(usageSample.bucket, '1m'),
				gte(usageSample.at, new Date(from).toISOString()),
				lt(usageSample.at, new Date(current).toISOString())
			)
		)
		.all();
	const groups = new Map<
		string,
		{ kind: UsageKind; target: string; at: string; cpu: number; mem: number; n: number }
	>();
	for (const r of rows) {
		const at = new Date(Math.floor(Date.parse(r.at) / QUARTER) * QUARTER).toISOString();
		const key = `${r.kind} ${r.target} ${at}`;
		const g = groups.get(key) ?? { kind: r.kind, target: r.target, at, cpu: 0, mem: 0, n: 0 };
		g.cpu += r.cpuPct;
		g.mem += r.memBytes;
		g.n++;
		groups.set(key, g);
	}
	if (groups.size > 0)
		db.insert(usageSample)
			.values(
				[...groups.values()].map((g) => ({
					kind: g.kind,
					target: g.target,
					bucket: '15m' as const,
					at: g.at,
					cpuPct: g.cpu / g.n,
					memBytes: Math.round(g.mem / g.n)
				}))
			)
			.run();
	const days = getMaintenance(db).metricsDays;
	const older = (bucket: '1m' | '15m', ms: number) =>
		db
			.delete(usageSample)
			.where(
				and(
					eq(usageSample.bucket, bucket),
					lt(usageSample.at, new Date(now.getTime() - ms).toISOString())
				)
			)
			.run();
	older('1m', KEEP_MINUTES_MS);
	older('15m', days * 86_400_000);
}

export function usageHistory(
	kind: UsageKind,
	target: string,
	range: UsageRange,
	db: Db = getDb(),
	now = new Date()
): UsagePoint[] {
	const { bucket, ms } = RANGE[range];
	return db
		.select({ at: usageSample.at, cpu: usageSample.cpuPct, mem: usageSample.memBytes })
		.from(usageSample)
		.where(
			and(
				eq(usageSample.kind, kind),
				eq(usageSample.target, target),
				eq(usageSample.bucket, bucket),
				gte(usageSample.at, new Date(now.getTime() - ms).toISOString())
			)
		)
		.orderBy(usageSample.at)
		.all()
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
