// Many uptime checks against one local fake HTTP server: how long a round takes, that the number of
// requests in flight stays bounded and that memory does not grow from round to round. The numbers
// it prints are recorded in docs/research/eszamanlilik-raporu.md.
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: () => undefined,
	resolve: () => undefined
}));

import { uptimeCheck, uptimeSample } from './db/schema.js';
import { lookupLoad, MAX_WAITING_LOOKUPS } from './notify/safe-fetch.js';
import {
	realProbe,
	runDueChecks,
	UPTIME_MAX_PARALLEL,
	UPTIME_PARALLEL,
	uptimePoolSize,
	uptimeSettled,
	type Prober
} from './uptime.js';

// a full collection before each reading, so the numbers show what is kept, not garbage not yet freed
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

const TARGETS = 500;
// now, as the results carry the real time: a fixed date would pass one day and nothing would be due
const t0 = new Date();

/** The fake server: answers after `delayMs`, or never when `hang` is set; counts what is open. */
const fake = { delayMs: 20, hang: false, inFlight: 0, peak: 0, requests: 0 };
const held = new Set<ServerResponse>();
const server = createServer((req, res) => {
	fake.requests++;
	fake.inFlight++;
	fake.peak = Math.max(fake.peak, fake.inFlight);
	const done = () => {
		fake.inFlight--;
		held.delete(res);
	};
	res.on('close', done);
	if (fake.hang) {
		held.add(res);
		return;
	}
	setTimeout(
		() => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>ok</p>'),
		fake.delayMs
	);
});
let base = '';

// the checks point at 127.0.0.1, which only an app's check may reach: the real probe (safeFetch,
// pinned dispatcher, timeouts) runs as for an app
const prober: Prober = (c) => realProbe({ ...c, targetKind: 'app' });

function addChecks(n: number, timeoutMs: number): void {
	const rows = Array.from({ length: n }, (_, i) => ({
		id: randomUUID(),
		targetKind: 'url' as const,
		targetId: '',
		name: `t${i}`,
		url: `${base}/t/${i}`,
		intervalMin: 1,
		timeoutMs,
		createdAt: t0.toISOString()
	}));
	for (let i = 0; i < rows.length; i += 100)
		state
			.db!.insert(uptimeCheck)
			.values(rows.slice(i, i + 100))
			.run();
}

const mb = (b: number) => Math.round((b / 1024 / 1024) * 10) / 10;
async function round(now: Date) {
	fake.peak = 0;
	const started = performance.now();
	const queued = await runDueChecks(prober, state.db!, now);
	await uptimeSettled();
	return { queued, ms: Math.round(performance.now() - started), peak: fake.peak };
}

describe('uptime worker pool', () => {
	it('grows with the queue between its limits and stays below the name lookup queue', () => {
		expect(uptimePoolSize(1)).toBe(UPTIME_PARALLEL);
		expect(uptimePoolSize(30)).toBe(UPTIME_PARALLEL);
		expect(uptimePoolSize(60)).toBe(12);
		expect(uptimePoolSize(200)).toBe(UPTIME_MAX_PARALLEL);
		expect(uptimePoolSize(5_000)).toBe(UPTIME_MAX_PARALLEL);
		expect(UPTIME_MAX_PARALLEL).toBeLessThan(MAX_WAITING_LOOKUPS);
	});
});

describe(`uptime with ${TARGETS} targets`, () => {
	beforeAll(async () => {
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(async () => {
		for (const r of held) r.destroy();
		server.closeAllConnections();
		await new Promise<void>((r) => server.close(() => r()));
	});
	beforeEach(() => {
		state.db = createDb(':memory:');
		runMigrations(state.db);
		Object.assign(fake, { delayMs: 20, hang: false, inFlight: 0, peak: 0, requests: 0 });
	});

	it('checks every target each round with bounded concurrency and flat memory', async () => {
		addChecks(TARGETS, 5_000);
		const rounds: { queued: number; ms: number; peak: number; rss: number; heap: number }[] = [];
		gc();
		const before = process.memoryUsage();
		for (let i = 0; i < 5; i++) {
			const r = await round(new Date(t0.getTime() + i * 60_000));
			gc();
			const mem = process.memoryUsage();
			rounds.push({
				...r,
				rss: mb(mem.rss - before.rss),
				heap: mb(mem.heapUsed - before.heapUsed)
			});
		}
		console.info('uptime load (20 ms answers)', JSON.stringify(rounds));
		for (const r of rounds) {
			expect(r.queued).toBe(TARGETS);
			expect(r.peak).toBeLessThanOrEqual(UPTIME_MAX_PARALLEL);
			// well inside the one-minute schedule
			expect(r.ms).toBeLessThan(30_000);
		}
		expect(fake.requests).toBe(TARGETS * 5);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(TARGETS * 5);
		// no connection, timer or lookup left behind
		expect(fake.inFlight).toBe(0);
		expect(lookupLoad()).toEqual({ running: 0, names: 0 });
		// memory: what the later rounds keep does not grow (a few MB of noise)
		expect(Math.abs(rounds[4].heap - rounds[1].heap)).toBeLessThan(5);
	}, 120_000);

	it('a round of targets that never answer grows the pool, ends within the timeouts and closes every socket', async () => {
		fake.hang = true;
		const n = TARGETS;
		addChecks(n, 500);
		const r = await round(t0);
		console.info('uptime load (no answer, 0.5 s timeout)', JSON.stringify({ n, ...r }));
		expect(r.queued).toBe(n);
		expect(r.peak).toBeLessThanOrEqual(UPTIME_MAX_PARALLEL);
		// regression: with a fixed pool of 6 this took n / 6 timeouts (42 s here; 14 minutes with the
		// default 10 s timeout), so a one-minute check ran every 14 minutes. The pool grows with the
		// queue: about n / 24 timeouts and a short tail.
		expect(r.peak).toBeGreaterThan(UPTIME_PARALLEL);
		expect(r.ms).toBeLessThan(Math.ceil(n / UPTIME_MAX_PARALLEL) * 500 + 8_000);
		const failed = state.db!.select().from(uptimeCheck).all();
		expect(failed.every((c) => c.failures === 1 && c.lastError !== null)).toBe(true);
		// the probe's dispatcher is closed: the server sees every connection go
		await new Promise((res) => setTimeout(res, 200));
		expect(fake.inFlight).toBe(0);
	}, 120_000);
});
