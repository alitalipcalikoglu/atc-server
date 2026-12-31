// Resource sampler: polls the agent every 5 s, keeps raw samples for 2 h, 1-minute averages for 48 h
// and 15-minute averages for 30 d, and fans the latest sample out to SSE subscribers.
import { newestBehindClock } from '#lib/server/db/ahead-of-clock.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { and, asc, eq, gte, lt, sql, type AnyColumn } from 'drizzle-orm';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { RANGE_MS, statsToPoint, type RangeValue, type Stats } from '#lib/shared/stats.js';
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { metricSample, type MetricSample } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';

export type { Stats } from '#lib/shared/stats.js';
export type Range = RangeValue;

export const SAMPLE_MS = 5_000;
/** The pause between samples while no one watches the live charts. */
export const IDLE_SAMPLE_MS = 15_000;

/**
 * How long to wait before the next sample: 5 s while a page shows live figures, 15 s otherwise.
 * Nobody reads the five-second figures of a server nobody looks at: the minute averages have four
 * samples each, and the rules ask for minutes of load, not seconds. It was 15 s only while the
 * machine was busy, so an idle server was asked twelve times a minute.
 */
export function nextSampleMs(watching: boolean): number {
	return watching ? SAMPLE_MS : IDLE_SAMPLE_MS;
}
const RETENTION_MS = { raw: 2 * 3600_000, '1m': 48 * 3600_000, '15m': 30 * 86_400_000 } as const;
const BUCKET_MS = { '1m': 60_000, '15m': 900_000 } as const;

export type Point = Omit<MetricSample, 'id' | 'bucket'>;
export const toPoint: (s: Stats) => Point = statsToPoint;

/**
 * Average of points, timestamped at the bucket start. With `weights` (the time each point stands
 * for) it is weighted by time: samples 5 s apart and 15 s apart in one bucket would otherwise
 * count a quiet stretch three times as much as a busy one.
 */
export function average(points: Point[], at: string, weights?: number[]): Point {
	const w = (i: number) => (weights ? (weights[i] ?? 0) : 1);
	const total = points.reduce((a, _p, i) => a + w(i), 0) || points.length;
	const avg = (k: keyof Omit<Point, 'at'>) =>
		points.reduce((a, p, i) => a + p[k] * (weights && total ? w(i) : 1), 0) /
		(weights && total ? total : points.length);
	return {
		at,
		cpuPct: Math.round(avg('cpuPct') * 10) / 10,
		memUsed: Math.round(avg('memUsed')),
		memTotal: Math.round(avg('memTotal')),
		swapUsed: Math.round(avg('swapUsed')),
		load1: Math.round(avg('load1') * 100) / 100,
		netRx: Math.round(avg('netRx')),
		netTx: Math.round(avg('netTx')),
		diskRead: Math.round(avg('diskRead')),
		diskWrite: Math.round(avg('diskWrite')),
		processes: Math.round(avg('processes'))
	};
}

/** The time a raw sample stands for, from the gap to the one before it (unknown: the usual 5 s). */
export const sampleSpan = (gapMs: number | null): number =>
	gapMs === null || gapMs <= 0 ? SAMPLE_MS : Math.min(gapMs, IDLE_SAMPLE_MS);

export const bucketStart = (iso: string, ms: number) =>
	new Date(Math.floor(Date.parse(iso) / ms) * ms).toISOString();

/** Target buckets rolled per step: about 720 raw or 1440 minute rows in memory at a time. */
export const ROLLUP_STEP_BUCKETS = { '1m': 60, '15m': 96 } as const;

/**
 * Rolls finished source buckets (older than the current one) into the target bucket. Works in
 * bucket-aligned steps of ROLLUP_STEP_BUCKETS, each in its own transaction, so a long backlog (the
 * first run, a panel that was down for hours) never reads every row at once.
 */
export function rollup(db: Db, from: 'raw' | '1m', to: '1m' | '15m', now = Date.now()): number {
	const size = BUCKET_MS[to];
	const currentStart = Math.floor(now / size) * size;
	const last = newestBehindClock(
		db,
		`metrics ${to}`,
		() =>
			db
				.select({ at: metricSample.at })
				.from(metricSample)
				.where(eq(metricSample.bucket, to))
				.orderBy(sql`${metricSample.at} desc`)
				.limit(1)
				.get()?.at,
		[{ table: metricSample, at: metricSample.at }],
		now,
		size
	);
	let since: number;
	if (last) since = Date.parse(last) + size;
	else {
		const first = db
			.select({ at: metricSample.at })
			.from(metricSample)
			.where(eq(metricSample.bucket, from))
			.orderBy(asc(metricSample.at))
			.limit(1)
			.get();
		if (!first) return 0;
		since = Date.parse(bucketStart(first.at, size));
	}
	const step = ROLLUP_STEP_BUCKETS[to] * size;
	let n = 0;
	let prev: number | null = null;
	while (since < currentStart) {
		const until = Math.min(since + step, currentStart);
		const rows = db
			.select()
			.from(metricSample)
			.where(
				and(
					eq(metricSample.bucket, from),
					gte(metricSample.at, new Date(since).toISOString()),
					lt(metricSample.at, new Date(until).toISOString())
				)
			)
			.orderBy(asc(metricSample.at))
			.all();
		if (rows.length === 0) {
			// a gap (the panel was down): jump to the bucket of the next source row
			const next = db
				.select({ at: metricSample.at })
				.from(metricSample)
				.where(
					and(eq(metricSample.bucket, from), gte(metricSample.at, new Date(until).toISOString()))
				)
				.orderBy(asc(metricSample.at))
				.limit(1)
				.get();
			if (!next) break;
			since = Date.parse(bucketStart(next.at, size));
			continue;
		}
		const groups = new Map<string, { pts: Point[]; weights: number[] }>();
		for (const r of rows) {
			const k = bucketStart(r.at, size);
			const t = Date.parse(r.at);
			// a raw sample stands for the time since the one before it (at most the longest planned
			// interval: a gap while the panel was down is not the sample's); a minute row for a minute
			const weight = from === 'raw' ? sampleSpan(prev === null ? null : t - prev) : 1;
			prev = t;
			const group = groups.get(k);
			if (group) {
				group.pts.push(r);
				group.weights.push(weight);
			} else groups.set(k, { pts: [r], weights: [weight] });
		}
		db.transaction((tx) => {
			for (const [at, { pts, weights }] of groups) {
				tx.insert(metricSample)
					.values({ ...average(pts, at, weights), bucket: to })
					.run();
				n++;
			}
		});
		since = until;
	}
	return n;
}

/** Drops samples past their retention; the 15-minute history length comes from the setting. */
export async function prune(
	db: Db,
	now = Date.now(),
	days15m = getMaintenance(db).metricsDays
): Promise<number> {
	const retention = { ...RETENTION_MS, '15m': days15m * 86_400_000 };
	let n = 0;
	for (const [bucket, ms] of Object.entries(retention) as [MetricSample['bucket'], number][])
		n += await deleteInChunks(
			db,
			metricSample,
			and(eq(metricSample.bucket, bucket), lt(metricSample.at, new Date(now - ms).toISOString()))!
		);
	return n;
}

/**
 * Quarter-hour rows averaged per hour or day inside SQLite: 720 points for 30 days, not 2880, and
 * one a day for a year.
 */
function averaged(db: Db, since: string, per: 'hour' | 'day'): Point[] {
	const bucket =
		per === 'hour'
			? sql<string>`substr(${metricSample.at}, 1, 13) || ':00:00.000Z'`
			: sql<string>`substr(${metricSample.at}, 1, 10) || 'T00:00:00.000Z'`;
	const avg = (c: AnyColumn, digits = 0) =>
		digits
			? sql<number>`round(avg(${c}), ${digits})`
			: sql<number>`cast(round(avg(${c})) AS integer)`;
	return db
		.select({
			at: bucket,
			cpuPct: avg(metricSample.cpuPct, 1),
			memUsed: avg(metricSample.memUsed),
			memTotal: avg(metricSample.memTotal),
			swapUsed: avg(metricSample.swapUsed),
			load1: avg(metricSample.load1, 2),
			netRx: avg(metricSample.netRx),
			netTx: avg(metricSample.netTx),
			diskRead: avg(metricSample.diskRead),
			diskWrite: avg(metricSample.diskWrite),
			processes: avg(metricSample.processes)
		})
		.from(metricSample)
		.where(and(eq(metricSample.bucket, '15m'), gte(metricSample.at, since)))
		.groupBy(bucket)
		.orderBy(bucket)
		.all();
}

export function history(range: Range, db: Db = getDb(), now = Date.now()): Point[] {
	// what the sampler still holds belongs to the last minute of the hour's chart
	if (range === '1h') writeHeld(db);
	if (range === '30d' || range === '90d' || range === '365d')
		return averaged(
			db,
			new Date(now - RANGE_MS[range]).toISOString(),
			range === '30d' ? 'hour' : 'day'
		);
	const spec = {
		'1h': ['raw', 3600_000],
		'24h': ['1m', 86_400_000],
		'7d': ['15m', 7 * 86_400_000]
	} as const;
	const [bucket, ms] = spec[range];
	return db
		.select()
		.from(metricSample)
		.where(
			and(eq(metricSample.bucket, bucket), gte(metricSample.at, new Date(now - ms).toISOString()))
		)
		.orderBy(asc(metricSample.at))
		.all()
		.map((r) => {
			const { id, bucket, ...p } = r;
			void id;
			void bucket;
			return p;
		});
}

// ---- live sampler --------------------------------------------------------------------------------
type Listener = (s: Stats) => void;
const listeners = new Set<Listener>();
let latestStats: Stats | null = null;
let agentUp: boolean | null = null;
let timer: NodeJS.Timeout | null = null;
let lastRollup = 0;

export const latest = () => latestStats;
export const isAgentUp = () => agentUp === true;
/** Listeners that are a page showing live figures; the alert rules listen too and are no page. */
const pages = new Set<Listener>();
/** Whether a page shows live figures now. */
export const watched = (): boolean => pages.size > 0;

/**
 * `page: false` for a listener that is not somebody looking (the alert rules). Before: they
 * subscribe once for good, so "nobody is watching" was never true and a busy server was never
 * sampled at the slower pace.
 */
export function subscribe(fn: Listener, { page = true }: { page?: boolean } = {}): () => void {
	listeners.add(fn);
	if (page) pages.add(fn);
	return () => {
		listeners.delete(fn);
		pages.delete(fn);
	};
}

async function tick(): Promise<void> {
	let s: Stats;
	try {
		s = await agent.call('system.stats', {}, { timeoutMs: 4000 });
	} catch (err) {
		if (agentUp !== false)
			log.warn({ err: (err as Error).message }, 'agent unreachable; metrics paused');
		agentUp = false;
		return;
	}
	if (agentUp !== true) log.info('agent reachable; metrics sampling');
	agentUp = true;
	latestStats = s;
	for (const fn of listeners) fn(s);
	keepSample(getDb(), toPoint(s), Date.now(), watched());
}

/** Samples not written yet: they go to the database once a minute, or when somebody looks. */
let held: Point[] = [];
let lastPrune = 0;
const PRUNE_EVERY_MS = 3600_000;
/** Writes the samples that are held, in one transaction; nothing when there are none. */
export function writeHeld(db: Db): void {
	if (held.length === 0) return;
	const rows = held.map((p) => ({ ...p, bucket: 'raw' as const }));
	held = [];
	db.insert(metricSample).values(rows).run();
}
/**
 * Stores one sample. While a page shows live figures it is written at once, as the hour's chart
 * reads the database. Otherwise the samples of a minute are written together with that minute's
 * sums, in one transaction: each one was a write of its own, twelve a minute on a server nobody
 * looked at, with the sums and three prunes beside them. A panel that ends in
 * between loses at most that minute of five-second figures. Old rows go once an hour: what is kept
 * is counted in hours and days.
 */
export function keepSample(db: Db, point: Point, now: number, watching: boolean): void {
	held.push(point);
	// (before it: the clock was set back, and the sums would wait until it has caught up)
	const minute = now - lastRollup > 60_000 || now < lastRollup;
	if (!minute) {
		if (watching) writeHeld(db);
		return;
	}
	lastRollup = now;
	db.transaction(() => {
		writeHeld(db);
		rollup(db, 'raw', '1m', now);
		rollup(db, '1m', '15m', now);
	});
	if (now - lastPrune >= PRUNE_EVERY_MS || now < lastPrune) {
		lastPrune = now;
		void prune(db, now).catch((err: unknown) => log.warn({ err }, 'metrics prune failed'));
	}
}
/** Tests: the sampler starts over. */
export function resetSampler(): void {
	held = [];
	lastRollup = 0;
	lastPrune = 0;
}

export function startSampler(): void {
	if (timer) return;
	// the next sample is timed from the end of the last one: a slow agent never piles them up
	const loop = (): void => {
		void tick()
			.catch((err: unknown) => log.warn({ err }, 'metrics sample failed'))
			.finally(() => {
				timer = setTimeout(loop, nextSampleMs(watched()));
				timer.unref();
			});
	};
	timer = setTimeout(loop, 0);
	timer.unref();
}
