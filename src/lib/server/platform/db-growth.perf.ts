// How big the panel database gets, and how fast its busiest reads stay, as a server gains apps,
// containers and uptime checks. Each table is filled to its steady state (what its retention keeps
// at the default intervals), the file is checkpointed and measured, then the reads the pages make
// are timed. Numbers go to docs/research/eszamanlilik-raporu.md. Run with `npm run test:perf`.
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import {
	auditLog,
	deploy,
	loginAttempt,
	metricSample,
	notificationChannel,
	notificationEvent,
	notificationOutbox,
	task,
	taskRun,
	uptimeCheck,
	uptimeHour,
	uptimeSample,
	usageSample
} from '#lib/server/db/schema.js';
import { runMaintenance } from '#lib/server/panel/maintenance.js';
import { pruneRuns } from '#lib/server/host/task-runs.js';
import { uptimeHistory, uptimePercents } from '#lib/server/uptime/history.js';
import { usageHistory } from '#lib/server/host/usage.js';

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

/** The longest the nightly run may hold the server in one piece. */
const STALL_LIMIT_MS = 500;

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

/**
 * A year of a busy server in the tables that carry text: what people and the server did, most of
 * it older than what the nightly run keeps. The measurement tables alone said nothing of these
 * (audit 2026-12-23).
 */
function fillRecords(db: Db, now: number): number {
	const YEAR = 365 * DAY;
	const spread = (n: number) => every(now - YEAR, now, Math.floor(YEAR / n));
	let rows = 0;
	rows += insertMany(
		db,
		spread(200_000),
		(b) =>
			void db
				.insert(auditLog)
				.values(
					b.map((t, i) => ({
						at: iso(t),
						actor: `user-${i % 5}`,
						action: 'app.env.save',
						target: `app-${i % 40}`,
						detail: JSON.stringify({
							keys: ['DATABASE_URL', 'SESSION_SECRET'],
							note: 'x'.repeat(200)
						}),
						ip: '203.0.113.7'
					}))
				)
				.run()
	);
	rows += insertMany(
		db,
		spread(100_000),
		(b) =>
			void db
				.insert(loginAttempt)
				.values(
					b.map((t, i) => ({
						at: iso(t),
						ip: `198.51.100.${i % 250}`,
						username: 'admin',
						ok: i % 9 === 0
					}))
				)
				.run()
	);
	db.insert(notificationChannel)
		.values({
			id: 'ch',
			kind: 'webhook',
			name: 'ch',
			configEnc: 'x',
			createdAt: iso(now - YEAR),
			updatedAt: iso(now - YEAR)
		})
		.run();
	rows += insertMany(
		db,
		spread(50_000),
		(b) =>
			void db
				.insert(notificationEvent)
				.values(
					b.map((t, i) => ({
						kind: 'uptime.down',
						key: `check-${i % 200}`,
						severity: 'warning' as const,
						title: 'Site yanıt vermiyor',
						body: 'y'.repeat(300),
						state: 'resolved' as const,
						firedAt: iso(t),
						resolvedAt: iso(t + MIN)
					}))
				)
				.run()
	);
	// two deliveries of every event: the foreign key to the event is what a prune walks
	rows += insertMany(
		db,
		spread(100_000),
		(b) =>
			void db
				.insert(notificationOutbox)
				.values(
					b.map((t, i) => ({
						channelId: 'ch',
						eventId: 1 + (Math.floor(i / 2) % 50_000),
						payload: 'z'.repeat(400),
						status: 'sent' as const,
						nextAt: iso(t),
						createdAt: iso(t),
						sentAt: iso(t)
					}))
				)
				.run()
	);
	rows += insertMany(
		db,
		spread(1500),
		(b) =>
			void db
				.insert(deploy)
				.values(
					b.map((t, i) => ({
						targetKind: 'app' as const,
						targetId: `app-${i % 40}`,
						kind: 'git' as const,
						status: 'ok' as const,
						actor: 'user-1',
						startedAt: iso(t),
						finishedAt: iso(t + MIN),
						log: 'npm run build\n'.repeat(4000)
					}))
				)
				.run()
	);
	db.insert(task)
		.values({
			id: 'tk',
			name: 'tk',
			command: 'true',
			user: 'root',
			cwd: '/',
			schedule: '*:0/5',
			createdAt: iso(now - YEAR),
			updatedAt: iso(now - YEAR)
		})
		.run();
	rows += insertMany(
		db,
		spread(100_000),
		(b) =>
			void db
				.insert(taskRun)
				.values(
					b.map((t) => ({
						taskId: 'tk',
						inv: `inv-${t}`,
						startedAt: iso(t),
						finishedAt: iso(t + 1000),
						ok: true,
						result: 'success',
						code: 0,
						output: 'done\n'.repeat(20)
					}))
				)
				.run()
	);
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

	// The nightly run on a database that was never pruned: what it holds the panel for. Every prune
	// works in slices and lets the server answer between them; one long statement (a delete that
	// walks a foreign key without an index took seconds) shows as a stall here.
	it('gece bakımı: bir yıllık kayıt', async () => {
		const path = join(dir, 'kayitlar.db');
		const db = createDb(path);
		runMigrations(db);
		const now = Date.parse('2026-12-20T12:00:00.000Z');
		const rows = fillRecords(db, now);
		db.$client.pragma('wal_checkpoint(TRUNCATE)');
		const before = statSync(path).size;
		const stalls = monitorEventLoopDelay({ resolution: 5 });
		stalls.enable();
		const t0 = performance.now();
		const failed: string[] = [];
		const gone = await runMaintenance(db, new Date(now), failed);
		await pruneRuns(db, now);
		const pruneMs = performance.now() - t0;
		stalls.disable();
		const longestMs = stalls.max / 1e6;
		db.$client.pragma('wal_checkpoint(TRUNCATE)');
		const after = statSync(path).size;
		db.$client.close();
		console.log(
			JSON.stringify({
				scale: 'kayıtlar',
				rows,
				mb: +(before / 1048576).toFixed(1),
				mbAfter: +(after / 1048576).toFixed(1),
				gone,
				pruneS: +(pruneMs / 1000).toFixed(1),
				longestStallMs: +longestMs.toFixed(0)
			})
		);
		expect(failed).toEqual([]);
		// audit lines are kept for a year by default: nothing of them is due
		expect(gone.outbox).toBeGreaterThan(0);
		expect(gone.events).toBeGreaterThan(0);
		// no slice holds the panel long enough for a request to time out behind it
		expect(longestMs).toBeLessThan(STALL_LIMIT_MS);
	});
});
