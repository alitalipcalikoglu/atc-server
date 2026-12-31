import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { metricSample } from '#lib/server/db/schema.js';
import {
	average,
	sampleSpan,
	bucketStart,
	history,
	prune,
	rollup,
	toPoint,
	type Point,
	type Stats,
	nextSampleMs,
	SAMPLE_MS,
	IDLE_SAMPLE_MS,
	keepSample,
	resetSampler
} from './metrics.js';
import { testDb } from '#lib/server/db/db-testing.js';

const stats = (at: string, cpu: number): Stats => ({
	at,
	cpu: { usagePct: cpu, cores: [cpu] },
	memory: {
		totalBytes: 1000,
		usedBytes: 500,
		availableBytes: 500,
		swapTotalBytes: 0,
		swapUsedBytes: 0
	},
	loadavg: [1, 1, 1],
	net: [
		{ iface: 'a', rxBytesPerSec: 10, txBytesPerSec: 1, rxBytes: 0, txBytes: 0 },
		{ iface: 'b', rxBytesPerSec: 5, txBytesPerSec: 2, rxBytes: 0, txBytes: 0 }
	],
	diskIo: { readBytesPerSec: 3, writeBytesPerSec: 4 },
	uptimeSec: 1,
	processes: 10
});

describe('metrics', () => {
	it('flattens stats into a point, summing interfaces', () => {
		expect(toPoint(stats('2026-01-01T00:00:00.000Z', 12.5))).toMatchObject({
			cpuPct: 12.5,
			netRx: 15,
			netTx: 3,
			diskRead: 3,
			memUsed: 500
		});
	});
	it('averages points at the bucket start', () => {
		const a = toPoint(stats('2026-01-01T00:00:05.000Z', 10));
		const b = toPoint(stats('2026-01-01T00:00:10.000Z', 30));
		expect(average([a, b], bucketStart(a.at, 60_000))).toMatchObject({
			at: '2026-01-01T00:00:00.000Z',
			cpuPct: 20
		});
	});
	// a minute sampled every 5 s while quiet and every 15 s while busy averaged the quiet part 3×
	it('weights samples by the time each stands for', () => {
		const quiet = Array.from({ length: 6 }, (_, i) =>
			toPoint(stats(`2026-01-01T00:00:${String(5 + i * 5).padStart(2, '0')}.000Z`, 10))
		);
		const busy = [45, 60].map((s) =>
			toPoint(stats(new Date(Date.parse('2026-01-01T00:00:00.000Z') + s * 1000).toISOString(), 100))
		);
		const weights = [5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 15_000, 15_000];
		// 30 s at 10 % and 30 s at 100 %: 55 %, not the 32.5 % of a plain mean
		expect(average([...quiet, ...busy], '2026-01-01T00:00:00.000Z', weights).cpuPct).toBe(55);
		expect(sampleSpan(null)).toBe(5_000);
		expect(sampleSpan(15_000)).toBe(15_000);
		// the panel was down for an hour: the next sample does not stand for that hour
		expect(sampleSpan(3_600_000)).toBe(15_000);
	});

	// regression: the first rollup, or one after hours down, read every source row
	// at once; it now works in bounded steps and skips gaps without a query per empty hour
	it('rolls a long backlog in bounded steps with the same result', () => {
		const db = testDb();
		const base = Date.parse('2026-02-01T00:00:00.000Z');
		const rows: Point[] = [];
		// 3 h of samples, a 2-day gap, then 1 h more
		for (let i = 0; i < 3 * 720; i++)
			rows.push(toPoint(stats(new Date(base + i * 5000).toISOString(), i % 100)));
		const later = base + 2 * 86_400_000;
		for (let i = 0; i < 720; i++)
			rows.push(toPoint(stats(new Date(later + i * 5000).toISOString(), i % 100)));
		for (const p of rows)
			db.insert(metricSample)
				.values({ ...p, bucket: 'raw' })
				.run();
		const spy = vi.spyOn(db, 'select');
		const n = rollup(db, 'raw', '1m', later + 3600_000 + 1);
		expect(n).toBe(4 * 60);
		// one step per hour of data plus the bounded lookups, not one per hour of the gap
		expect(spy.mock.calls.length).toBeLessThan(20);
		spy.mockRestore();
		const mins = db.select().from(metricSample).where(eq(metricSample.bucket, '1m')).all();
		expect(mins).toHaveLength(240);
		expect(mins.every((r) => r.cpuPct >= 0)).toBe(true);
		expect(rollup(db, 'raw', '1m', later + 3600_000 + 1)).toBe(0);
	});

	it('weights by time in the rollup itself', () => {
		const db = testDb();
		const base = Date.parse('2026-01-01T00:00:00.000Z');
		const at = (s: number, cpu: number) =>
			db
				.insert(metricSample)
				.values({ ...toPoint(stats(new Date(base + s * 1000).toISOString(), cpu)), bucket: 'raw' })
				.run();
		for (let s = 0; s < 30; s += 5) at(s, 10);
		at(45, 100);
		at(59, 100);
		rollup(db, 'raw', '1m', base + 90_000);
		const [m] = history('24h', db, base + 90_000);
		// 6 quiet samples (5 s each, the first one unknown = 5 s) and two busy ones of 15 s and 14 s
		expect(m.cpuPct).toBeCloseTo((6 * 5 * 10 + 15 * 100 + 14 * 100) / (30 + 29), 0);
	});

	// regression: one sum written while the clock of the server was a year ahead,
	// and nothing was summed again until that date
	it('goes on summing after the clock was ahead: what is dated ahead of it is removed', () => {
		const db = testDb();
		const base = Date.parse('2026-01-01T00:00:00.000Z');
		const add = (ms: number, bucket: 'raw' | '1m') =>
			db
				.insert(metricSample)
				.values({ ...toPoint(stats(new Date(ms).toISOString(), 7)), bucket })
				.run();
		const year = 365 * 86_400_000;
		add(base + year, '1m');
		add(base + year + 5000, 'raw');
		for (let s = 0; s < 120; s += 5) add(base + s * 1000, 'raw');
		const now = base + 150_000;
		expect(rollup(db, 'raw', '1m', now)).toBe(2);
		const rows = db.select().from(metricSample).all();
		expect(rows.every((r) => Date.parse(r.at) <= now)).toBe(true);
		expect(rows.filter((r) => r.bucket === '1m')).toHaveLength(2);
		// a sum of the minute before last is no row "ahead of the clock"
		expect(rollup(db, 'raw', '1m', now)).toBe(0);
		expect(db.select().from(metricSample).all()).toHaveLength(rows.length);
	});

	it('rolls raw samples into 1m and 15m buckets, leaving the current bucket open, and prunes', async () => {
		const db = testDb();
		const base = Date.parse('2026-01-01T00:00:00.000Z');
		const insert = (p: Point) =>
			db
				.insert(metricSample)
				.values({ ...p, bucket: 'raw' })
				.run();
		for (let i = 0; i < 36; i++) insert(toPoint(stats(new Date(base + i * 5000).toISOString(), i)));
		// now = 00:02:30 → minutes 0 and 1 are finished, minute 2 is open
		const now = base + 150_000;
		expect(rollup(db, 'raw', '1m', now)).toBe(2);
		expect(rollup(db, 'raw', '1m', now)).toBe(0); // idempotent
		const m = history('24h', db, now);
		expect(m.map((p) => p.cpuPct)).toEqual([5.5, 17.5]);
		expect(rollup(db, '1m', '15m', base + 16 * 60_000)).toBe(1);
		await prune(db, base + 3 * 3600_000);
		expect(history('1h', db, base + 3 * 3600_000)).toHaveLength(0);
		expect(history('7d', db, base + 3 * 3600_000)).toHaveLength(1);
	});
	// review (whole-project analysis): the alert rules listen for good, which counted as a page
	it('counts a page as watching, not the alert rules', async () => {
		const { subscribe, watched } = await import('./metrics.js');
		const rules = subscribe(() => undefined, { page: false });
		expect(watched()).toBe(false);
		const page = subscribe(() => undefined);
		expect(watched()).toBe(true);
		page();
		expect(watched()).toBe(false);
		rules();
	});

	// regression: an idle server was sampled every 5 s, and each sample was a write of its own
	it('samples less often while no one watches', () => {
		expect(nextSampleMs(false)).toBe(IDLE_SAMPLE_MS);
		expect(nextSampleMs(true)).toBe(SAMPLE_MS);
		expect(IDLE_SAMPLE_MS).toBeGreaterThan(SAMPLE_MS);
	});

	it('writes the samples of a minute together while no one watches, each at once for a page', () => {
		const db = testDb();
		resetSampler();
		const raw = () => db.select().from(metricSample).where(eq(metricSample.bucket, 'raw')).all();
		const at = Date.UTC(2026, 11, 24, 10, 0, 0);
		const point = (ms: number): Point => ({
			at: new Date(ms).toISOString(),
			cpuPct: 10,
			memUsed: 1,
			memTotal: 2,
			swapUsed: 0,
			load1: 0,
			netRx: 0,
			netTx: 0,
			diskRead: 0,
			diskWrite: 0,
			processes: 1
		});
		// the first one starts a minute
		keepSample(db, point(at), at, false);
		expect(raw()).toHaveLength(1);
		keepSample(db, point(at + 15_000), at + 15_000, false);
		keepSample(db, point(at + 30_000), at + 30_000, false);
		expect(raw()).toHaveLength(1);
		// somebody opens the hour's chart: what is held is there
		expect(history('1h', db, at + 31_000)).toHaveLength(3);
		keepSample(db, point(at + 45_000), at + 45_000, true);
		expect(raw()).toHaveLength(4);
		keepSample(db, point(at + 60_000), at + 60_000, false);
		expect(raw()).toHaveLength(4);
		keepSample(db, point(at + 75_000), at + 75_000, false);
		expect(raw()).toHaveLength(6);
		resetSampler();
	});

	// regression: after the clock was set back an hour, no sums were written until it had caught up
	it('writes on when the clock is set back', () => {
		const db = testDb();
		resetSampler();
		const at = Date.UTC(2026, 11, 24, 10, 0, 0);
		const point = (ms: number): Point => ({
			at: new Date(ms).toISOString(),
			cpuPct: 10,
			memUsed: 1,
			memTotal: 2,
			swapUsed: 0,
			load1: 0,
			netRx: 0,
			netTx: 0,
			diskRead: 0,
			diskWrite: 0,
			processes: 1
		});
		keepSample(db, point(at), at, false);
		const back = at - 3600_000;
		keepSample(db, point(back), back, false);
		const raw = db.select().from(metricSample).where(eq(metricSample.bucket, 'raw')).all();
		expect(raw).toHaveLength(2);
		// and the sums of a minute that is over with them
		keepSample(db, point(back + 90_000), back + 90_000, false);
		const sums = db.select().from(metricSample).where(eq(metricSample.bucket, '1m')).all();
		expect(sums.some((r) => r.at < new Date(back + 60_000).toISOString())).toBe(true);
		resetSampler();
	});

	// concurrency report 7.6: 30 days were read as 2880 quarter-hour rows per chart
	it('averages 30 days per hour inside SQLite', () => {
		const db = testDb();
		const hour = Date.parse('2026-12-01T10:00:00.000Z');
		const row = (at: number, cpuPct: number, memUsed: number) => ({
			at: new Date(at).toISOString(),
			bucket: '15m' as const,
			cpuPct,
			memUsed,
			memTotal: 1000,
			swapUsed: 0,
			load1: 0.5,
			netRx: 10,
			netTx: 20,
			diskRead: 0,
			diskWrite: 0,
			processes: 100
		});
		for (let q = 0; q < 4; q++)
			db.insert(metricSample)
				.values(row(hour + q * 900_000, 10 + q, 100 + q))
				.run();
		db.insert(metricSample)
			.values(row(hour + 3600_000, 50, 500))
			.run();
		const points = history('30d', db, hour + 2 * 86_400_000);
		const point = (at: number, cpuPct: number, memUsed: number) => {
			const { bucket, ...p } = row(at, cpuPct, memUsed);
			void bucket;
			return p;
		};
		expect(points).toEqual([point(hour, 11.5, 102), point(hour + 3600_000, 50, 500)]);
		// regression: what is kept beyond 30 days had no chart; one point a day there
		const day = Math.floor(hour / 86_400_000) * 86_400_000;
		expect(history('30d', db, hour + 60 * 86_400_000)).toEqual([]);
		for (const range of ['90d', '365d'] as const)
			expect(history(range, db, hour + 60 * 86_400_000)).toEqual([point(day, 19.2, 181)]);
	});
});
