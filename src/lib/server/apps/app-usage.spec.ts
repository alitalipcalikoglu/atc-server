import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	fired: [] as string[],
	resolved: [] as string[],
	watched: [] as string[][],
	memoryPercent: 85
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	getRules: () => ({ appMemoryPercent: state.memoryPercent }),
	fire: (kind: string, key: string) => state.fired.push(`${kind} ${key}`),
	resolve: (kind: string, key: string) => state.resolved.push(`${kind} ${key}`),
	resolveMissing: (_kind: string, live: string[]) => state.watched.push(live)
}));

import { app, usageSample } from '#lib/server/db/schema.js';
import { deleteAppRow } from '#lib/server/apps/apps.js';
import { agent } from '#lib/server/agent/client.js';
import { evaluateMemory, memoryLimit, sampleApps } from './app-usage.js';
import { pruneUsage, rollup, storeSamples, usageHistory } from '#lib/server/host/usage.js';
import { testDb } from '#lib/server/db/db-testing.js';

const MB = 1024 * 1024;
const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const minute = (n: number) => new Date(T0 + n * 60_000);

beforeEach(() => {
	state.db = testDb();
	state.fired.length = 0;
	state.resolved.length = 0;
	const now = new Date().toISOString();
	state.db
		.insert(app)
		.values({
			id: 'shop',
			name: 'Shop',
			user: 'app-shop',
			dir: '/srv/apps/shop',
			source: '{"kind":"archive"}',
			script: 'server.js',
			port: 4001,
			envEnc: '',
			recipe: '[]',
			maxMemory: '100M',
			createdAt: now,
			updatedAt: now
		})
		.run();
});

describe('app usage', () => {
	// regression: the status of an app is that of its worst process: with a worker that had failed beside
	// the web process nothing of the app was recorded, and its memory limit was watched no more
	it('samples what runs of an app, whatever another process of it does', async () => {
		const call = vi.spyOn(agent, 'call').mockResolvedValue({
			processes: [
				{ name: 'app-shop', pid: 41, status: 'online', cpuPct: 7, memoryBytes: 90 * MB },
				{ name: 'app-shop:worker', pid: null, status: 'errored', cpuPct: null, memoryBytes: null }
			]
		} as never);
		expect(await sampleApps(state.db!, minute(0))).toBe(1);
		expect(state.db!.select().from(usageSample).all()).toMatchObject([
			{ target: 'shop', memBytes: 90 * MB }
		]);
		call.mockRestore();
	});

	it('reads the restart limit', () => {
		expect(memoryLimit({ maxMemory: '100M' })).toBe(100 * MB);
		expect(memoryLimit({ maxMemory: '1G' })).toBe(1024 * MB);
		expect(memoryLimit({ maxMemory: null })).toBeNull();
	});

	// the minutes are looked up one by one: none may be lost at the edges, and a gap stays a gap
	it('gives every minute of the day from its first to this one, and only of that target', () => {
		const from = -24 * 60;
		for (const i of [from - 1, from, from + 1, -61, -60, -59, -5, -1, 0])
			for (const target of ['shop', 'other'])
				storeSamples('container', [{ target, cpuPct: 7.26, memBytes: i + 5000 }], minute(i));
		const at = (range: '1h' | '24h', now: Date) =>
			usageHistory('container', 'shop', range, state.db!, now).map((p) => p.at);
		const times = (list: number[]) => list.map((i) => minute(i).toISOString());
		expect(at('24h', minute(0))).toEqual(times([from, from + 1, -61, -60, -59, -5, -1, 0]));
		expect(at('1h', minute(0))).toEqual(times([-60, -59, -5, -1, 0]));
		// in the middle of a minute: the one it is in, and none from before the range
		expect(at('1h', new Date(T0 + 30_000))).toEqual(times([-59, -5, -1, 0]));
		expect(usageHistory('container', 'shop', '1h', state.db!, minute(0))[0]).toEqual({
			at: minute(-60).toISOString(),
			cpu: 7.3,
			mem: 4940
		});
	});

	it('keeps minute samples and averages finished quarter hours once', async () => {
		for (let i = 0; i < 20; i++)
			storeSamples(
				'app',
				[{ target: 'shop', cpuPct: i < 15 ? 10 : 50, memBytes: 40 * MB }],
				minute(i)
			);
		rollup(state.db!, minute(20));
		rollup(state.db!, minute(21));
		// the quarter in progress (10:15) is left for later
		const quarters = usageHistory('app', 'shop', '7d', state.db!, minute(21));
		expect(quarters).toEqual([{ at: '2026-12-19T10:00:00.000Z', cpu: 10, mem: 40 * MB }]);
		expect(usageHistory('app', 'shop', '1h', state.db!, minute(21))).toHaveLength(20);
		// samples older than two days go; the second, finished quarter is averaged before they do
		rollup(state.db!, new Date(T0 + 3 * 86_400_000));
		await pruneUsage(state.db!, new Date(T0 + 3 * 86_400_000));
		expect(
			state
				.db!.select()
				.from(usageSample)
				.all()
				.map((r) => r.bucket)
		).toEqual(['15m', '15m']);
	});

	// regression: see db/ahead-of-clock.ts
	it('goes on averaging after the clock was ahead: what is dated ahead of it is removed', () => {
		const ahead = new Date(T0 + 365 * 86_400_000).toISOString();
		state
			.db!.insert(usageSample)
			.values([
				{ kind: 'app', target: 'shop', bucket: '15m', at: ahead, cpuPct: 1, memBytes: MB },
				{ kind: 'app', target: 'shop', bucket: '1m', at: ahead, cpuPct: 1, memBytes: MB }
			])
			.run();
		for (let i = 0; i < 20; i++)
			storeSamples('app', [{ target: 'shop', cpuPct: 10, memBytes: 40 * MB }], minute(i));
		rollup(state.db!, minute(20));
		expect(usageHistory('app', 'shop', '7d', state.db!, minute(21))).toEqual([
			{ at: '2026-12-19T10:00:00.000Z', cpu: 10, mem: 40 * MB }
		]);
		const rows = state.db!.select().from(usageSample).all();
		expect(rows.some((r) => r.at === ahead)).toBe(false);
	});

	it('warns when memory stays near the limit for ten minutes and clears well below it', () => {
		const apps = [{ id: 'shop', name: 'Shop', maxMemory: '100M' }];
		for (let i = 0; i < 9; i++)
			storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 90 * MB }], minute(i));
		evaluateMemory(apps, state.db!, minute(9));
		expect(state.fired).toEqual([]);
		storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 92 * MB }], minute(9));
		evaluateMemory(apps, state.db!, minute(9));
		expect(state.fired).toEqual(['app.memory shop']);
		// between the two thresholds nothing changes
		storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 80 * MB }], minute(10));
		evaluateMemory(apps, state.db!, minute(10));
		expect(state.resolved).toEqual([]);
		storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 50 * MB }], minute(11));
		evaluateMemory(apps, state.db!, minute(11));
		expect(state.resolved).toEqual(['app.memory shop']);
		// regression: with its limit taken away the alert stayed open for good
		evaluateMemory([{ ...apps[0], maxMemory: null }], state.db!, minute(12));
		expect(state.watched.at(-1)).toEqual([]);
	});

	it('warns at the share the rule sets, and clears ten points below it', () => {
		const apps = [{ id: 'shop', name: 'Shop', maxMemory: '100M' }];
		state.memoryPercent = 60;
		try {
			for (let i = 0; i < 10; i++)
				storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 65 * MB }], minute(i));
			evaluateMemory(apps, state.db!, minute(9));
			expect(state.fired).toEqual(['app.memory shop']);
			storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 55 * MB }], minute(10));
			evaluateMemory(apps, state.db!, minute(10));
			expect(state.resolved).toEqual([]);
			storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: 45 * MB }], minute(11));
			evaluateMemory(apps, state.db!, minute(11));
			expect(state.resolved).toEqual(['app.memory shop']);
		} finally {
			state.memoryPercent = 85;
		}
	});

	it('removes the history with the app, and keeps apart a container of the same name', () => {
		storeSamples('app', [{ target: 'shop', cpuPct: 1, memBytes: MB }], minute(0));
		storeSamples('container', [{ target: 'shop', cpuPct: 2, memBytes: 2 * MB }], minute(0));
		expect(usageHistory('container', 'shop', '1h', state.db!, minute(1))).toEqual([
			{ at: minute(0).toISOString(), cpu: 2, mem: 2 * MB }
		]);
		deleteAppRow('shop', state.db!);
		expect(usageHistory('app', 'shop', '1h', state.db!, minute(1))).toEqual([]);
		state.db!.delete(usageSample).run();
		expect(state.db!.select().from(usageSample).all()).toEqual([]);
	});
});

describe('container usage', () => {
	it('samples the running containers by name and rolls them up with the apps', async () => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		try {
			const { sampleContainers } = await import('#lib/server/docker/container-usage.js');
			const { listContainers } = await import('#lib/server/docker/docker.js');
			const running = (await listContainers(false)).map((c) => c.name);
			expect(running.length).toBeGreaterThan(0);
			expect(await sampleContainers(state.db!, minute(0))).toBe(running.length);
			for (const name of running)
				expect(usageHistory('container', name, '1h', state.db!, minute(1))).toEqual([
					{ at: minute(0).toISOString(), cpu: 1.5, mem: 150_000_000 }
				]);
		} finally {
			delete process.env.ATC_E2E_FAKE_STATS;
		}
	});
});

describe('usage rollup at scale', () => {
	it('averages many targets inside SQLite and removes a long backlog in slices', async () => {
		const targets = Array.from({ length: 1200 }, (_, i) => `c${i}`);
		for (let i = 0; i < 15; i++)
			storeSamples(
				'container',
				targets.map((target, n) => ({ target, cpuPct: n % 2 ? 20 : 40, memBytes: (n + 1) * MB })),
				minute(i)
			);
		rollup(state.db!, minute(16));
		const quarters = state
			.db!.select()
			.from(usageSample)
			.all()
			.filter((r) => r.bucket === '15m');
		expect(quarters).toHaveLength(1200);
		expect(quarters.find((r) => r.target === 'c1')).toMatchObject({
			kind: 'container',
			at: '2026-12-19T10:00:00.000Z',
			cpuPct: 20,
			memBytes: 2 * MB
		});
		// 18 000 minute samples past their two days: removed in slices, none left behind
		rollup(state.db!, new Date(T0 + 3 * 86_400_000));
		await pruneUsage(state.db!, new Date(T0 + 3 * 86_400_000));
		const left = state.db!.select().from(usageSample).all();
		expect(left.every((r) => r.bucket === '15m')).toBe(true);
		expect(left).toHaveLength(1200);
	});
});
