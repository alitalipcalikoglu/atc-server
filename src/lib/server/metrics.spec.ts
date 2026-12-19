import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { metricSample } from './db/schema.js';
import {
	average,
	bucketStart,
	history,
	prune,
	rollup,
	toPoint,
	type Point,
	type Stats,
	nextSampleMs,
	SAMPLE_MS,
	BUSY_SAMPLE_MS
} from './metrics.js';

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
	it('rolls raw samples into 1m and 15m buckets, leaving the current bucket open, and prunes', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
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
	it('samples less often while the machine is busy and no one watches', () => {
		const stats = (usagePct: number, load: number) =>
			({ cpu: { usagePct, cores: [0, 0] }, loadavg: [load, 0, 0] }) as unknown as Parameters<
				typeof nextSampleMs
			>[0];
		expect(nextSampleMs(null, false)).toBe(SAMPLE_MS);
		expect(nextSampleMs(stats(20, 1), false)).toBe(SAMPLE_MS);
		expect(nextSampleMs(stats(95, 1), false)).toBe(BUSY_SAMPLE_MS);
		expect(nextSampleMs(stats(20, 5), false)).toBe(BUSY_SAMPLE_MS);
		// a page with live charts keeps the usual pace
		expect(nextSampleMs(stats(95, 5), true)).toBe(SAMPLE_MS);
	});
});
