// How big the panel database gets, and how fast its busiest reads stay, as a server gains apps,
// containers and uptime checks. Each table is filled to its steady state (what its retention keeps
// at the default intervals), the file is checkpointed and measured, then the reads the pages make
// are timed. Numbers go to docs/research/eszamanlilik-raporu.md. Run with `npm run test:perf`.
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from './db/index.js';
import { metricSample, uptimeCheck, uptimeHour, uptimeSample, usageSample } from './db/schema.js';
import { uptimeHistory, uptimePercents } from './uptime.js';
import { usageHistory } from './usage.js';

const DAY = 86_400_000;
const MIN = 60_000;
/** Default check interval (uptime_check.interval_min) and the retentions of each table. */
const CHECK_EVERY = 5 * MIN;
const KEEP = {
	uptimeRaw: 2 * DAY,
	uptimeHours: 30 * DAY,
	usageMinutes: 2 * DAY,
	usageQuarters: 30 * DAY,
	metricsRaw: 2 * 3600_000,
	metrics1m: 2 * DAY,
	metrics15m: 30 * DAY
};

const SCALES = [
	{ name: 'küçük', targets: 20, checks: 20 },
	{ name: 'orta', targets: 200, checks: 200 },
	{ name: 'büyük', targets: 1000, checks: 500 }
] as const;

const dir = mkdtempSync(join(tmpdir(), 'atc-growth-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const iso = (t: number) => new Date(t).toISOString();

function insertMany<T>(db: Db, rows: Iterable<T>, put: (batch: T[]) => void): number {
	let batch: T[] = [];
	let n = 0;
	const flush = () => {
		if (batch.length === 0) return;
		db.transaction(() => put(batch));
		n += batch.length;
		batch = [];
	};
	for (const r of rows) {
		batch.push(r);
		if (batch.length === 400) flush();
	}
	flush();
	return n;
}

function* every(from: number, to: number, step: number) {
	for (let t = from; t < to; t += step) yield t;
}

function fill(db: Db, targets: number, checks: number, now: number): number {
	let rows = 0;
	const metric = (t: number, bucket: 'raw' | '1m' | '15m') => ({
		at: iso(t),
		bucket,
		cpuPct: 12.5,
		load1: 0.4,
		load5: 0.3,
		load15: 0.2,
		memUsed: 2e9,
		memTotal: 8e9,
		swapUsed: 0,
		diskUsed: 4e10,
		diskTotal: 1e11,
		netRx: 1234,
		netTx: 2345,
		diskRead: 100,
		diskWrite: 200,
		processes: 180
	});
	for (const [bucket, keep, step] of [
		['raw', KEEP.metricsRaw, 5000],
		['1m', KEEP.metrics1m, MIN],
		['15m', KEEP.metrics15m, 15 * MIN]
	] as const)
		rows += insertMany(
			db,
			every(now - keep, now, step),
			(b) =>
				void db
					.insert(metricSample)
					.values(b.map((t) => metric(t, bucket)))
					.run()
		);

	const ids = Array.from({ length: checks }, (_, i) => `check-${i}`);
	db.insert(uptimeCheck)
		.values(
			ids.map((id) => ({
				id,
				targetKind: 'url' as const,
				targetId: id,
				url: `https://${id}.example.com/`,
				createdAt: iso(now - KEEP.uptimeHours)
			}))
		)
		.run();
	for (const id of ids) {
		rows += insertMany(
			db,
			every(now - KEEP.uptimeRaw, now, CHECK_EVERY),
			(b) =>
				void db
					.insert(uptimeSample)
					.values(b.map((t) => ({ checkId: id, at: iso(t), ok: true, ms: 120, status: 200 })))
					.run()
		);
		rows += insertMany(
			db,
			every(now - KEEP.uptimeHours, now - KEEP.uptimeRaw, 3600_000),
			(b) =>
				void db
					.insert(uptimeHour)
					.values(b.map((t) => ({ checkId: id, at: iso(t), n: 12, ok: 12, msSum: 1440 })))
					.run()
		);
	}

	for (let i = 0; i < targets; i++) {
		const kind = i % 2 === 0 ? ('app' as const) : ('container' as const);
		const target = `${kind}-${i}`;
		for (const [bucket, keep, step] of [
			['1m', KEEP.usageMinutes, MIN],
			['15m', KEEP.usageQuarters, 15 * MIN]
		] as const)
			rows += insertMany(
				db,
				every(now - keep, now, step),
				(b) =>
					void db
						.insert(usageSample)
						.values(
							b.map((t) => ({ kind, target, bucket, at: iso(t), cpuPct: 3.2, memBytes: 2e8 }))
						)
						.run()
			);
	}
	return rows;
}

const time = (fn: () => unknown, runs = 5): number => {
	fn();
	const t = performance.now();
	for (let i = 0; i < runs; i++) fn();
	return (performance.now() - t) / runs;
};

describe('database growth', () => {
	for (const s of SCALES)
		it(`${s.name}: ${s.targets} uygulama/kapsayıcı, ${s.checks} uptime denetimi`, () => {
			const path = join(dir, `${s.name}.db`);
			const db = createDb(path);
			runMigrations(db);
			const now = Date.parse('2026-12-20T12:00:00.000Z');
			const t0 = performance.now();
			const rows = fill(db, s.targets, s.checks, now);
			const fillMs = performance.now() - t0;
			db.$client.pragma('wal_checkpoint(TRUNCATE)');
			const bytes = statSync(path).size;
			const at = new Date(now);
			const percentsMs = time(() => uptimePercents(db, at));
			const historyMs = time(() => uptimeHistory('check-0', '30d', db, at));
			const usageMs = time(() => usageHistory('app', 'app-0', '7d', db, at));
			db.$client.close();
			console.log(
				JSON.stringify({
					scale: s.name,
					targets: s.targets,
					checks: s.checks,
					rows,
					mb: +(bytes / 1048576).toFixed(1),
					fillS: +(fillMs / 1000).toFixed(1),
					uptimePercentsMs: +percentsMs.toFixed(1),
					uptimeHistory30dMs: +historyMs.toFixed(2),
					usageHistory7dMs: +usageMs.toFixed(2)
				})
			);
			expect(rows).toBeGreaterThan(0);
			// the page reads stay cheap however many rows there are: indexed and bounded
			expect(historyMs).toBeLessThan(50);
			expect(usageMs).toBeLessThan(50);
		});
});
