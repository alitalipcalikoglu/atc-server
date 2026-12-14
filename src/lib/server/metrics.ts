// Resource sampler: polls the agent every 5 s, keeps raw samples for 2 h, 1-minute averages for 48 h
// and 15-minute averages for 30 d, and fans the latest sample out to SSE subscribers.
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { metricSample, type MetricSample } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';

export type Stats = OpResult<'system.stats'>;
export type Range = '1h' | '24h' | '7d' | '30d';
export const RANGES: readonly Range[] = ['1h', '24h', '7d', '30d'];

export const SAMPLE_MS = 5_000;
const RETENTION_MS = { raw: 2 * 3600_000, '1m': 48 * 3600_000, '15m': 30 * 86_400_000 } as const;
const BUCKET_MS = { '1m': 60_000, '15m': 900_000 } as const;

export type Point = Omit<MetricSample, 'id' | 'bucket'>;

export function toPoint(s: Stats): Point {
	const sum = (k: 'rxBytesPerSec' | 'txBytesPerSec') => s.net.reduce((a, n) => a + n[k], 0);
	return {
		at: s.at,
		cpuPct: s.cpu.usagePct,
		memUsed: s.memory.usedBytes,
		memTotal: s.memory.totalBytes,
		swapUsed: s.memory.swapUsedBytes,
		load1: s.loadavg[0],
		netRx: sum('rxBytesPerSec'),
		netTx: sum('txBytesPerSec'),
		diskRead: s.diskIo.readBytesPerSec,
		diskWrite: s.diskIo.writeBytesPerSec,
		processes: s.processes
	};
}

/** Average of points, timestamped at the bucket start. */
export function average(points: Point[], at: string): Point {
	const n = points.length;
	const avg = (k: keyof Omit<Point, 'at'>) => points.reduce((a, p) => a + p[k], 0) / n;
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

export const bucketStart = (iso: string, ms: number) =>
	new Date(Math.floor(Date.parse(iso) / ms) * ms).toISOString();

/** Rolls finished source buckets (older than the current one) into the target bucket, then prunes. */
export function rollup(db: Db, from: 'raw' | '1m', to: '1m' | '15m', now = Date.now()): number {
	const size = BUCKET_MS[to];
	const currentStart = new Date(Math.floor(now / size) * size).toISOString();
	const last = db
		.select({ at: metricSample.at })
		.from(metricSample)
		.where(eq(metricSample.bucket, to))
		.orderBy(sql`${metricSample.at} desc`)
		.limit(1)
		.get();
	const since = last ? new Date(Date.parse(last.at) + size).toISOString() : '';
	const rows = db
		.select()
		.from(metricSample)
		.where(
			and(
				eq(metricSample.bucket, from),
				gte(metricSample.at, since),
				lt(metricSample.at, currentStart)
			)
		)
		.orderBy(asc(metricSample.at))
		.all();
	const groups = new Map<string, Point[]>();
	for (const r of rows) {
		const k = bucketStart(r.at, size);
		groups.set(k, [...(groups.get(k) ?? []), r]);
	}
	let n = 0;
	db.transaction((tx) => {
		for (const [at, pts] of groups) {
			tx.insert(metricSample)
				.values({ ...average(pts, at), bucket: to })
				.run();
			n++;
		}
	});
	return n;
}

export function prune(db: Db, now = Date.now()): void {
	for (const [bucket, ms] of Object.entries(RETENTION_MS) as [MetricSample['bucket'], number][]) {
		db.delete(metricSample)
			.where(
				and(eq(metricSample.bucket, bucket), lt(metricSample.at, new Date(now - ms).toISOString()))
			)
			.run();
	}
}

export function history(range: Range, db: Db = getDb(), now = Date.now()): Point[] {
	const spec = {
		'1h': ['raw', 3600_000],
		'24h': ['1m', 86_400_000],
		'7d': ['15m', 7 * 86_400_000],
		'30d': ['15m', 30 * 86_400_000]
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
export function subscribe(fn: Listener): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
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
	const db = getDb();
	db.insert(metricSample)
		.values({ ...toPoint(s), bucket: 'raw' })
		.run();
	const now = Date.now();
	if (now - lastRollup > 60_000) {
		lastRollup = now;
		rollup(db, 'raw', '1m', now);
		rollup(db, '1m', '15m', now);
		prune(db, now);
	}
}

export function startSampler(): void {
	if (timer) return;
	void tick();
	timer = setInterval(() => void tick(), SAMPLE_MS);
	timer.unref();
}
