// CPU and memory of every hosted app over time: one sample a minute from pm2 (all processes of
// the app added up), rolled into 15-minute averages for the week view. An app whose memory stays
// close to its restart limit raises a warning before pm2 restarts it.
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { listApps, type AppRow } from '#lib/server/apps.js';
import { appProcesses } from '#lib/server/app-runtime.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { appUsageSample } from '#lib/server/db/schema.js';
import { getMaintenance } from '#lib/server/maintenance-settings.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { memoryToMb } from '#lib/apps.js';
import type { UsageRange } from '#lib/app-usage.js';

export type UsagePoint = { at: string; cpu: number; mem: number };
type Sample = { appId: string; cpuPct: number; memBytes: number };

const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
/** Minute samples are kept two days; the 15-minute ones as long as the server metrics. */
const KEEP_MINUTES_MS = 2 * 86_400_000;
/** Memory above this share of the limit for MEMORY_WINDOW minutes in a row warns; below the lower one it clears. */
export const MEMORY_WARN = 0.85;
export const MEMORY_CLEAR = 0.75;
export const MEMORY_WINDOW = 10;

const RANGE: Record<UsageRange, { bucket: '1m' | '15m'; ms: number }> = {
	'1h': { bucket: '1m', ms: 3_600_000 },
	'24h': { bucket: '1m', ms: 86_400_000 },
	'7d': { bucket: '15m', ms: 7 * 86_400_000 }
};

/** The app's restart limit in bytes, or null without one. */
export function memoryLimit(row: Pick<AppRow, 'maxMemory'>): number | null {
	const mb = Number(memoryToMb(row.maxMemory));
	return mb > 0 ? mb * 1024 * 1024 : null;
}

/** Stores one minute sample per running app. */
export function storeSamples(samples: readonly Sample[], at: Date, db: Db = getDb()): void {
	if (samples.length === 0) return;
	const iso = new Date(Math.floor(at.getTime() / MINUTE) * MINUTE).toISOString();
	db.insert(appUsageSample)
		.values(samples.map((s) => ({ ...s, bucket: '1m' as const, at: iso })))
		.run();
}

/**
 * Averages every finished quarter hour that has no 15-minute row yet, then removes what is past
 * its retention. Runs each minute; only the first minute of a quarter finds work.
 */
export function rollup(db: Db = getDb(), now = new Date()): void {
	const current = Math.floor(now.getTime() / QUARTER) * QUARTER;
	const last = db
		.select({ at: appUsageSample.at })
		.from(appUsageSample)
		.where(eq(appUsageSample.bucket, '15m'))
		.orderBy(desc(appUsageSample.at))
		.limit(1)
		.get()?.at;
	const from = last ? Date.parse(last) + QUARTER : current - 2 * KEEP_MINUTES_MS;
	const rows = db
		.select()
		.from(appUsageSample)
		.where(
			and(
				eq(appUsageSample.bucket, '1m'),
				gte(appUsageSample.at, new Date(from).toISOString()),
				lt(appUsageSample.at, new Date(current).toISOString())
			)
		)
		.all();
	const groups = new Map<
		string,
		{ appId: string; at: string; cpu: number; mem: number; n: number }
	>();
	for (const r of rows) {
		const at = new Date(Math.floor(Date.parse(r.at) / QUARTER) * QUARTER).toISOString();
		const key = `${r.appId} ${at}`;
		const g = groups.get(key) ?? { appId: r.appId, at, cpu: 0, mem: 0, n: 0 };
		g.cpu += r.cpuPct;
		g.mem += r.memBytes;
		g.n++;
		groups.set(key, g);
	}
	if (groups.size > 0)
		db.insert(appUsageSample)
			.values(
				[...groups.values()].map((g) => ({
					appId: g.appId,
					bucket: '15m' as const,
					at: g.at,
					cpuPct: g.cpu / g.n,
					memBytes: Math.round(g.mem / g.n)
				}))
			)
			.run();
	const days = getMaintenance(db).metricsDays;
	db.delete(appUsageSample)
		.where(
			and(
				eq(appUsageSample.bucket, '1m'),
				lt(appUsageSample.at, new Date(now.getTime() - KEEP_MINUTES_MS).toISOString())
			)
		)
		.run();
	db.delete(appUsageSample)
		.where(
			and(
				eq(appUsageSample.bucket, '15m'),
				lt(appUsageSample.at, new Date(now.getTime() - days * 86_400_000).toISOString())
			)
		)
		.run();
}

export function usageHistory(
	appId: string,
	range: UsageRange,
	db: Db = getDb(),
	now = new Date()
): UsagePoint[] {
	const { bucket, ms } = RANGE[range];
	return db
		.select({ at: appUsageSample.at, cpu: appUsageSample.cpuPct, mem: appUsageSample.memBytes })
		.from(appUsageSample)
		.where(
			and(
				eq(appUsageSample.appId, appId),
				eq(appUsageSample.bucket, bucket),
				gte(appUsageSample.at, new Date(now.getTime() - ms).toISOString())
			)
		)
		.orderBy(appUsageSample.at)
		.all()
		.map((r) => ({ at: r.at, cpu: Math.round(r.cpu * 10) / 10, mem: r.mem }));
}

/** Warns while an app's memory stays near its restart limit; clears once it is well below. */
export function evaluateMemory(
	apps: readonly Pick<AppRow, 'id' | 'name' | 'maxMemory'>[],
	db: Db = getDb(),
	now = new Date()
): void {
	const since = new Date(now.getTime() - (MEMORY_WINDOW + 0.5) * MINUTE).toISOString();
	for (const app of apps) {
		const limit = memoryLimit(app);
		if (limit === null) continue;
		const recent = db
			.select({ mem: appUsageSample.memBytes })
			.from(appUsageSample)
			.where(
				and(
					eq(appUsageSample.appId, app.id),
					eq(appUsageSample.bucket, '1m'),
					gte(appUsageSample.at, since)
				)
			)
			.orderBy(appUsageSample.at)
			.all()
			.map((r) => r.mem);
		const latest = recent.at(-1);
		if (latest === undefined) continue;
		const pct = Math.round((latest / limit) * 100);
		if (recent.length >= MEMORY_WINDOW && recent.every((v) => v >= limit * MEMORY_WARN))
			fire(
				'app.memory',
				app.id,
				{
					severity: 'warning',
					title: `${app.name} uses ${pct}% of its memory limit`,
					body: `pm2 restarts it at ${app.maxMemory}; memory stayed above ${MEMORY_WARN * 100}% for ${MEMORY_WINDOW} minutes.`,
					data: { app: app.id, percent: pct }
				},
				{ db }
			);
		else if (latest < limit * MEMORY_CLEAR)
			resolve('app.memory', app.id, { title: `${app.name} memory is back to ${pct}%` }, { db });
	}
}

/** The minute task: samples the running apps, rolls up, checks the memory limits. */
export async function sampleApps(db: Db = getDb(), now = new Date()): Promise<number> {
	const apps = listApps(db);
	if (apps.length === 0) return 0;
	const procs = await appProcesses(apps.map((a) => a.id));
	const samples: Sample[] = [];
	for (const a of apps) {
		const p = procs.get(a.id);
		if (p?.status === 'online')
			samples.push({ appId: a.id, cpuPct: p.cpuPct ?? 0, memBytes: p.memoryBytes ?? 0 });
	}
	storeSamples(samples, now, db);
	rollup(db, now);
	evaluateMemory(apps, db, now);
	return samples.length;
}
