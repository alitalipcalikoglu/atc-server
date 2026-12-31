import type { Db } from '#lib/server/db/index.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	refuse: false,
	fired: [] as { kind: string; key: string; title: string }[],
	resolved: [] as { kind: string; key: string; title: string }[]
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: (kind: string, key: string, input: { title: string }) => {
		if (state.refuse) throw new Error('disk full');
		state.fired.push({ kind, key, title: input.title });
	},
	resolve: (kind: string, key: string, input: { title: string }) => {
		if (state.refuse) throw new Error('disk full');
		state.resolved.push({ kind, key, title: input.title });
	},
	isOpen: (kind: string, key: string) =>
		state.fired.filter((f) => f.kind === kind && f.key === key).length >
		state.resolved.filter((f) => f.kind === kind && f.key === key).length
}));

import { site, uptimeCheck, uptimeHour, uptimeSample } from '#lib/server/db/schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { DEFAULT_MAINTENANCE } from '#lib/server/platform/maintenance-settings.js';
import { setSetting } from '#lib/server/settings.js';
import { say } from '#lib/server/notify/text.js';
import {
	createCheck,
	newCheckInput,
	newCheckProblem,
	updateCheck,
	getCheck,
	listChecks,
	setCheckEnabled,
	syncChecks
} from '#lib/server/uptime/checks.js';
import { runCheck, watchDns, type Prober } from '#lib/server/uptime/probe.js';
import {
	isDue,
	runDueChecks as queueDueChecks,
	uptimeSettled,
	uptimeQueue,
	watchQueue
} from '#lib/server/uptime/queue.js';
import {
	pruneSamples,
	rollupHours,
	uptimeRange,
	uptimePercents,
	unseenIn
} from '#lib/server/uptime/history.js';
import {
	containerKey,
	forgetHeldStill,
	heldStill,
	runsAgain
} from '#lib/server/platform/held-still.js';
import { testDb } from '#lib/server/db/db-testing.js';

/** The id of the check the user added for the Blog site. */
let blog = '';
const addCheck = (fields: Record<string, string>) => {
	const input = newCheckInput.parse({
		interval: '5',
		timeout: '10',
		name: '',
		url: '',
		expectStatus: '',
		downAfter: '2',
		keyword: '',
		...fields
	});
	return { problem: newCheckProblem(input, state.db!), add: () => createCheck(input, state.db!) };
};

const up: Prober = () => Promise.resolve({ ok: true, status: 200, ms: 120, error: null });
const down: Prober = () =>
	Promise.resolve({ ok: false, status: null, ms: 10_000, error: 'timeout' });

beforeEach(() => {
	state.db = testDb();
	state.fired.length = 0;
	state.resolved.length = 0;
	createSite(
		siteInput.parse({ name: 'Blog', domains: 'blog.test, www.blog.test', kind: 'static' }),
		state.db
	);
	blog = addCheck({ kind: 'site', target: 'blog' }).add();
});

/** Queues the due checks and waits for the pool, as the tests read the results right after. */
async function runDueChecks(prober: Prober, db: Db, now: Date): Promise<number> {
	const n = await queueDueChecks(prober, db, now);
	await uptimeSettled();
	return n;
}

describe('history', () => {
	it('reports uptime per range, buckets the chart and forgets old samples', async () => {
		syncChecks();
		const now = new Date('2026-12-19T12:00:00Z');
		const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
		const add = (minutesAgo: number, ok: boolean, ms: number) =>
			state
				.db!.insert(uptimeSample)
				.values({ checkId: blog, at: at(minutesAgo), ok, ms, status: ok ? 200 : null })
				.run();
		add(1, true, 100);
		add(2, true, 300);
		add(3, false, 10_000);
		add(4, true, 200);
		add(3 * 24 * 60, false, 0);
		add(40 * 24 * 60, true, 50);
		rollupHours(state.db!, now);
		expect(uptimePercents(state.db!, now).get(blog)).toEqual({
			'24h': 75,
			'7d': 60,
			'30d': 60
		});
		const points = uptimeRange(blog, '24h', state.db!, now).points;
		// the four recent ones share one 5-minute bucket: failures are left out of the average
		expect(points).toEqual([{ at: '2026-12-19T11:55:00.000Z', ms: 200, up: 75 }]);
		await pruneSamples(state.db!, now);
		// samples go after two days, the hours stay: the ranges read the same
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(4);
		expect(uptimePercents(state.db!, now).get(blog)).toEqual({
			'24h': 75,
			'7d': 60,
			'30d': 60
		});
		expect(uptimeRange(blog, '7d', state.db!, now).points.map((p) => p.up)).toEqual([0, 75]);
	});

	it('keeps the hours as long as the setting says, with the longer ranges to match', async () => {
		syncChecks();
		const now = new Date('2026-12-19T12:00:00Z');
		const hour = (daysAgo: number, ok: number) =>
			state
				.db!.insert(uptimeHour)
				.values({
					checkId: blog,
					at: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(),
					n: 4,
					ok,
					msSum: ok * 100,
					...{ secs: 1200, okSecs: ok * 300 }
				})
				.run();
		for (const [d, ok] of [
			[10, 4],
			[80, 2],
			[200, 0]
		] as const)
			hour(d, ok);
		expect(uptimeRange(blog, '90d', state.db!, now)).toMatchObject({
			percent: 75,
			points: [{ up: 50 }, { up: 100 }]
		});
		expect(uptimeRange(blog, '365d', state.db!, now).points).toHaveLength(3);
		const left = () => state.db!.select().from(uptimeHour).all().length;
		setSetting('maintenance', { ...DEFAULT_MAINTENANCE, uptimeDays: 90 }, state.db!);
		await pruneSamples(state.db!, now);
		expect(left()).toBe(2);
		setSetting('maintenance', DEFAULT_MAINTENANCE, state.db!);
		await pruneSamples(state.db!, now);
		expect(left()).toBe(1);
	});

	// regression: the range started at the full hour before it, so the day's share held up to 59
	// minutes more than a day
	it('counts exactly the range, not from the hour before it', async () => {
		syncChecks();
		const now = new Date('2026-12-19T12:40:00Z');
		const add = (iso: string, ok: boolean) =>
			state
				.db!.insert(uptimeSample)
				.values({ checkId: blog, at: iso, ok, ms: 10, status: ok ? 200 : null })
				.run();
		add('2026-12-18T12:20:00.000Z', false); // 24 h 20 min ago: outside the day
		add('2026-12-18T12:50:00.000Z', true); // 23 h 50 min ago: inside
		add('2026-12-19T12:30:00.000Z', true);
		add('2026-12-12T12:10:00.000Z', false); // 7 d 30 min ago: outside the week, same hour
		add('2026-12-12T12:50:00.000Z', true); // inside the week
		rollupHours(state.db!, now);
		await pruneSamples(state.db!, now);
		const p = uptimePercents(state.db!, now).get(blog)!;
		expect(p['24h']).toBe(100);
		// the week starts at the top of its first hour (its samples are gone, a share of its sum
		// would be a guess): that hour (1 ok of 2), the day's hour (1 of 2), the hour in progress (1)
		expect(p['7d']).toBe(60);
		expect(p['30d']).toBe(60);
	});

	// regression: a check that started just before the top of an hour and ended after it was stored
	// once its hour had been summed, and was lost when the samples went two days later
	it('sums an hour only once the checks started in it have ended', () => {
		syncChecks();
		const add = (iso: string, ok: boolean) =>
			state
				.db!.insert(uptimeSample)
				.values({ checkId: blog, at: iso, ok, ms: 10, status: ok ? 200 : null })
				.run();
		add('2026-12-19T10:30:00.000Z', true);
		rollupHours(state.db!, new Date('2026-12-19T11:00:05Z'));
		expect(state.db!.select().from(uptimeHour).all()).toHaveLength(0);
		// started at 10:59:50, stored when it ended at 11:00:20
		add('2026-12-19T10:59:50.000Z', false);
		const later = new Date('2026-12-19T11:02:01Z');
		rollupHours(state.db!, later);
		expect(state.db!.select().from(uptimeHour).all()).toEqual([
			expect.objectContaining({ at: '2026-12-19T10:00:00.000Z', n: 2, ok: 1 })
		]);
		// read once: from the sum, not again from the samples
		expect(uptimePercents(state.db!, later).get(blog)?.['24h']).toBe(50);
	});

	// regression: the uptime of 7 and 30 days was counted from every sample on each
	// page load; it now reads hour sums, so its cost does not follow how often the checks run
	it('keeps the range cost flat however often a check runs', async () => {
		syncChecks();
		const now = new Date('2026-12-19T12:30:00Z');
		const rows = [];
		for (let m = 1; m <= 30 * 24 * 60; m++)
			rows.push({
				checkId: blog,
				at: new Date(now.getTime() - m * 60_000).toISOString(),
				ok: m % 100 !== 0,
				ms: 50,
				status: 200
			});
		for (let i = 0; i < rows.length; i += 5_000)
			state
				.db!.insert(uptimeSample)
				.values(rows.slice(i, i + 5_000))
				.run();
		rollupHours(state.db!, now);
		await pruneSamples(state.db!, now);
		const raw = state.db!.select().from(uptimeSample).all().length;
		expect(raw).toBeLessThanOrEqual(2 * 24 * 60 + 60);
		const t = performance.now();
		for (let i = 0; i < 20; i++) uptimePercents(state.db!, now);
		expect((performance.now() - t) / 20).toBeLessThan(20);
		// the finished hours are read once an hour, and again once a check asks something else
		const read = vi.spyOn(state.db!, 'select');
		uptimePercents(state.db!, now);
		const again = read.mock.calls.length;
		state.db!.update(uptimeCheck).set({ historyFrom: '2026-12-10T00:00:00.000Z' }).run();
		read.mockClear();
		uptimePercents(state.db!, now);
		expect(read.mock.calls.length).toBe(again + 3);
		read.mockRestore();
		state.db!.update(uptimeCheck).set({ historyFrom: null }).run();
		expect(uptimePercents(state.db!, now).get(blog)?.['30d']).toBeCloseTo(99, 0);
	});

	// regression: due checks ran in fixed groups of six, so one slow target held up
	// the five beside it until the next group could start
	it('runs due checks in a pool where a slow target holds up only one worker', async () => {
		for (let i = 0; i < 8; i++)
			addCheck({ kind: 'url', target: '', url: `https://s${i}.example.com/` }).add();
		let running = 0;
		let most = 0;
		let slowRunning = false;
		let startedBesideSlow = 0;
		const prober: Prober = async (c) => {
			running++;
			most = Math.max(most, running);
			const slow = c.url.includes('s0.');
			if (slow) slowRunning = true;
			else if (slowRunning) startedBesideSlow++;
			await new Promise((r) => setTimeout(r, slow ? 80 : 5));
			if (slow) slowRunning = false;
			running--;
			return { ok: true, status: 200, ms: 5, error: null };
		};
		expect(await runDueChecks(prober, state.db!, new Date())).toBeGreaterThanOrEqual(8);
		expect(most).toBe(6);
		// with fixed groups nothing past the first six could start while the slow one ran
		expect(startedBesideSlow).toBeGreaterThan(5);
	});

	// regression: the minute task waited for every probe, so one slow target made the scheduler skip
	// the next minute for all of them, and the interval counted from the end of a slow probe
	it('never holds the minute task for a slow probe, and counts the interval from the start', async () => {
		for (let i = 0; i < 3; i++)
			addCheck({ kind: 'url', target: '', url: `https://t${i}.example.com/` }).add();
		let release = (): void => {};
		const prober: Prober = async (c) => {
			if (c.url.includes('t0.')) await new Promise<void>((r) => (release = r));
			return { ok: true, status: 200, ms: 5, error: null };
		};
		const t0 = new Date();
		const first = await Promise.race([
			queueDueChecks(prober, state.db!, t0),
			new Promise<'held'>((r) => setTimeout(() => r('held'), 500))
		]);
		expect(first).not.toBe('held');
		const queued = first as number;
		expect(queued).toBeGreaterThanOrEqual(3);
		// at the next due time the slow one is still going: it is not queued twice
		await new Promise((r) => setTimeout(r, 20));
		const next = new Date(t0.getTime() + 86_400_000);
		const again = await queueDueChecks(prober, state.db!, next);
		expect(again).toBe(queued - 1);
		release();
		await uptimeSettled();
		const slow = listChecks(state.db!).find((c) => c.url.includes('t0.'))!;
		expect(Date.parse(slow.lastAt!)).toBeLessThanOrEqual(t0.getTime() + 100);
	});

	// regression: see db/ahead-of-clock.ts. A check last run "next year" also
	// waited for that year before it ran again
	it('goes on summing and checking after the clock was ahead', () => {
		const now = new Date('2026-12-19T12:00:00Z');
		const ahead = '2027-12-19T12:00:00.000Z';
		state.db!.insert(uptimeHour).values({ checkId: blog, at: ahead, n: 1, ok: 1, msSum: 5 }).run();
		state
			.db!.insert(uptimeSample)
			.values([
				{ checkId: blog, at: ahead, ok: true, ms: 5, status: 200 },
				{ checkId: blog, at: '2026-12-19T09:10:00.000Z', ok: true, ms: 100, status: 200 },
				{ checkId: blog, at: '2026-12-19T09:20:00.000Z', ok: false, ms: 0, status: null }
			])
			.run();
		rollupHours(state.db!, now);
		expect(state.db!.select().from(uptimeHour).all()).toEqual([
			expect.objectContaining({ at: '2026-12-19T09:00:00.000Z', n: 2, ok: 1 })
		]);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(2);
		const row = { enabled: true, targetOn: true, intervalMin: 5, kind: 'site' as const };
		expect(isDue({ ...row, lastAt: ahead } as unknown as Parameters<typeof isDue>[0], now)).toBe(
			true
		);
		// a moment ahead (two clocks that differ by seconds) is no wrong clock
		const soon = new Date(now.getTime() + 20_000).toISOString();
		expect(isDue({ ...row, lastAt: soon } as unknown as Parameters<typeof isDue>[0], now)).toBe(
			false
		);
	});

	// regression: the row of a queued check is read again when its turn comes; a
	// database that threw there kept the place of the check for good
	it('gives the place back when a check cannot even be read, and goes on checking', async () => {
		const t0 = new Date('2026-12-20T10:00:00Z');
		let gone = false;
		const db = new Proxy(state.db!, {
			get(target, key, receiver) {
				if (gone) throw new Error('database is locked');
				return Reflect.get(target, key, receiver) as unknown;
			}
		});
		let probed = 0;
		const prober: Prober = () => {
			probed++;
			return Promise.resolve({ ok: true, status: 200, ms: 5, error: null });
		};
		const queued = queueDueChecks(prober, db, t0);
		// before the first of them has its turn
		gone = true;
		await uptimeSettled();
		gone = false;
		expect(await queued).toBeGreaterThan(0);
		expect(probed).toBe(0);
		expect(await runDueChecks(prober, state.db!, t0)).toBeGreaterThan(0);
		expect(probed).toBeGreaterThan(0);
	});
});

// the percentages counted only the runs there were: a day the server was off still read 100%
describe('time that was not measured', () => {
	const t = (min: number) => new Date(Date.UTC(2026, 11, 20, 0, min));
	const run = (min: number, prober: Prober = up) =>
		runCheck(getCheck(blog, state.db!)!, prober, state.db!, () => t(min));
	const silent: Prober = () =>
		Promise.resolve({
			ok: false,
			status: null,
			ms: 10,
			error: say('dns_silent'),
			unmeasured: 'dns'
		});

	it('is written down when the runs stopped for a while, and while they still do', async () => {
		await run(0);
		await run(5);
		await run(13); // a late run is no gap
		await run(120);
		expect(unseenIn('24h', state.db!, t(121)).get(blog)?.unmeasured).toBe((120 - 18) * 60_000);
		// open: nothing ran since minute 120
		expect(unseenIn('24h', state.db!, t(180)).get(blog)?.unmeasured).toBe((120 - 18 + 55) * 60_000);
		expect(uptimeRange(blog, '24h', state.db!, t(121)).unmeasuredMs).toBe((120 - 18) * 60_000);
	});

	// regression: an app stopped for its backup was told as down
	it('is the time an app was stopped for a backup, and nobody is told', async () => {
		createSite(
			siteInput.parse({
				...{ name: 'Shop', domains: 'shop.test', kind: 'container' },
				...{ container: 'shop/web', containerPort: '80' }
			}),
			state.db!
		);
		const shop = addCheck({ kind: 'site', target: 'shop' }).add();
		const look = (min: number, prober: Prober) =>
			runCheck(getCheck(shop, state.db!)!, prober, state.db!, () => t(min));
		try {
			await look(0, up);
			heldStill('shop-web-1', [containerKey('shop/web')]);
			for (const min of [5, 10, 15])
				expect(await look(min, down)).toMatchObject({ ok: false, unmeasured: 'backup' });
			expect(state.fired).toEqual([]);
			expect(getCheck(shop, state.db!)).toMatchObject({ state: 'up', failures: 0 });
			// it may answer while it is on its way down, and another one is not meant
			expect((await look(16, up)).unmeasured).toBeUndefined();
			expect((await runCheck(getCheck(blog, state.db!)!, down, state.db!)).unmeasured).toBe(
				undefined
			);
			// started again: a while for it to answer, then it counts
			runsAgain('shop-web-1', true, t(20).getTime());
			expect((await look(21, down)).unmeasured).toBe('backup');
			expect((await look(26, down)).unmeasured).toBeUndefined();
			// one that could not be started again is down at once
			heldStill('shop-web-1', [containerKey('shop/web')]);
			runsAgain('shop-web-1', false);
			await look(31, down);
			expect(state.fired).toMatchObject([{ kind: 'site.down', key: shop }]);
		} finally {
			forgetHeldStill();
		}
	});

	// regression: a silent target is asked every 15 minutes: that was told as time not measured, and
	// one failed look stood for fifteen minutes of being down
	it('counts the looks left out while a target is silent as failed, not as a gap', async () => {
		state.db!.update(uptimeCheck).set({ intervalMin: 1 }).run();
		for (let m = 0; m < 30; m++) await run(m);
		for (const m of [30, 31, 32, 34, 38, 46, 61, 76, 91]) await run(m, down);
		// said beside the figure: 53 of the 62 minutes down were not looked at
		expect(unseenIn('24h', state.db!, t(100)).get(blog)).toEqual({
			unmeasured: 0,
			assumed: 53 * 60_000
		});
		// 30 good looks, then 62 minutes of being down
		const share = uptimePercents(state.db!, t(91)).get(blog)!['24h']!;
		expect(share).toBeGreaterThan(31);
		expect(share).toBeLessThan(34);
		rollupHours(state.db!, t(200));
		expect(state.db!.select().from(uptimeHour).all()[0]).toMatchObject({
			...{ ok: 30, n: 36 },
			...{ okSecs: 1800, secs: 2160 }
		});
	});

	// regression: 60 looks of a minute weighed twelve times as much as 60 minutes of looks every five
	it('weighs every look by the time it stands for, also when the interval changes', async () => {
		state.db!.update(uptimeCheck).set({ intervalMin: 1 }).run();
		for (let m = 0; m < 30; m++) await run(m);
		state.db!.update(uptimeCheck).set({ intervalMin: 5, downAfter: 9 }).run();
		for (let m = 34; m < 64; m += 5) await run(m, down);
		// half an hour each: 30 looks and 6
		expect(uptimePercents(state.db!, t(64)).get(blog)?.['24h']).toBe(50);
	});

	// regression: the panel came back after hours, and all of them were told as down
	it('takes only the wait it chose itself for down, and what lies past it for not known', async () => {
		state.db!.update(uptimeCheck).set({ intervalMin: 1 }).run();
		for (const m of [0, 1, 2, 4, 8, 16, 31]) await run(m, down);
		const before = unseenIn('24h', state.db!, t(32)).get(blog)!.assumed;
		await run(331, down);
		const after = unseenIn('24h', state.db!, t(332)).get(blog)!;
		expect(after.assumed - before).toBe(14 * 60_000);
		expect(after.unmeasured).toBe((331 - 46) * 60_000);
	});

	// regression: figures an upgrade had put together from the old record were shown like measured ones
	it('says up to when the figures were put together from an older record', async () => {
		await run(0);
		state
			.db!.update(uptimeCheck)
			.set({ estimatedUntil: t(5).toISOString() })
			.run();
		expect(uptimeRange(blog, '24h', state.db!, t(6)).estimatedUntil).toBe(t(5).toISOString());
		state
			.db!.update(uptimeCheck)
			.set({ estimatedUntil: t(-60).toISOString() })
			.run();
		expect(uptimeRange(blog, '24h', state.db!, t(6)).estimatedUntil).toBeNull();
	});

	// regression: the domain of a site changed, and the new address went on with the old one's figures
	it('begins the figures anew when the site moves to another domain', async () => {
		syncChecks(state.db!, t(0));
		await run(0, down);
		state.db!.update(site).set({ domains: '["moved.test"]' }).run();
		syncChecks(state.db!, t(7));
		expect(getCheck(blog, state.db!)?.historyFrom).toBe(t(7).toISOString());
		await run(10);
		expect(uptimePercents(state.db!, t(11)).get(blog)?.['24h']).toBe(100);
	});

	// regression: the line of the chart left out the time taken for down, the number above it did not
	it('shows the time taken for down in the chart as in the number', async () => {
		state.db!.update(uptimeCheck).set({ intervalMin: 1 }).run();
		for (let m = 0; m < 30; m++) await run(m);
		for (const m of [30, 31, 32, 34, 38, 46, 61, 76, 91]) await run(m, down);
		const r = uptimeRange(blog, '24h', state.db!, t(91));
		expect(r.percent).toBeLessThan(34);
		const last = r.points.at(-1)!;
		expect(last.up).toBe(0);
		// the buckets of the silence are there, each as down as the number says
		expect(r.points.filter((p) => p.up === 0).length).toBeGreaterThan(1);
	});

	// regression: another address went on with the figures of the one before
	it('begins the figures anew when a check asks for something else', async () => {
		await run(0, down);
		await run(5, down);
		const row = getCheck(blog, state.db!)!;
		const input = {
			...{ id: blog, name: row.name, url: row.url, interval: 5, timeout: row.timeoutMs / 1000 },
			...{ downAfter: row.downAfter, expectStatus: row.expectStatus, keyword: row.keyword }
		};
		updateCheck({ ...input, timeout: 7 }, state.db!, t(6));
		expect(getCheck(blog, state.db!)?.historyFrom).toBeNull();
		updateCheck({ ...input, url: 'https://elsewhere.example.com' }, state.db!, t(7));
		expect(getCheck(blog, state.db!)?.historyFrom).toBe(t(7).toISOString());
		await run(10);
		await run(15);
		expect(uptimePercents(state.db!, t(16)).get(blog)?.['24h']).toBe(100);
		expect(uptimeRange(blog, '24h', state.db!, t(16)).percent).toBe(100);
		rollupHours(state.db!, t(200));
		expect(uptimeRange(blog, '7d', state.db!, t(200)).percent).toBe(100);
	});

	it('a check that was off is not "not measured"', async () => {
		await run(0);
		setCheckEnabled(blog, false, state.db!);
		expect(unseenIn('24h', state.db!, t(300)).size).toBe(0);
		setCheckEnabled(blog, true, state.db!);
		await run(300);
		expect(unseenIn('24h', state.db!, t(301)).size).toBe(0);
	});

	// one minute without DNS sent "not responding" for every site at once
	it('a run without DNS neither marks the target down nor counts against it', async () => {
		await run(0);
		for (const m of [5, 10, 15, 20]) await run(m, silent);
		expect(getCheck(blog, state.db!)).toMatchObject({
			state: 'up',
			failures: 0,
			lastAt: t(20).toISOString()
		});
		expect(state.fired).toEqual([]);
		expect(uptimePercents(state.db!, t(21)).get(blog)?.['24h']).toBe(100);
		await run(25);
		expect(unseenIn('24h', state.db!, t(26)).get(blog)?.unmeasured).toBe(20 * 60_000);
	});

	it('is told once for the server, and only when it lasts', async () => {
		await watchDns(state.db!, t(0), () => Promise.resolve(true));
		state.resolved.length = 0;
		await run(0, silent);
		const works = vi.fn(() => Promise.resolve(false));
		await watchDns(state.db!, t(1), works);
		expect(state.fired).toEqual([]);
		await watchDns(state.db!, t(2), works);
		expect(state.fired.map((f) => f.kind)).toEqual(['dns.down']);
		works.mockResolvedValue(true);
		await watchDns(state.db!, t(3), works);
		expect(state.resolved.map((f) => f.kind)).toEqual(['dns.down']);
		// nothing to look at any more: no query is spent
		await watchDns(state.db!, t(4), works);
		expect(works).toHaveBeenCalledTimes(3);
	});

	it('a run that waited longer than its interval is told', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: t(0) });
		try {
			// the pool is full of checks that hang; one more waits
			const ends: (() => void)[] = [];
			const hang: Prober = () =>
				new Promise((done) => ends.push(() => done({ ok: true, status: 200, ms: 1, error: null })));
			state
				.db!.insert(uptimeCheck)
				.values(
					Array.from({ length: 6 }, (_, i) => ({
						id: `x${i}`,
						targetKind: 'url' as const,
						targetId: '',
						url: 'https://x.test/',
						intervalMin: 1,
						createdAt: ''
					}))
				)
				.run();
			await queueDueChecks(hang, state.db!, t(0));
			expect(uptimeQueue()).toMatchObject({ running: 6, waiting: 1 });
			vi.setSystemTime(t(2));
			expect(uptimeQueue().maxDelayMs).toBe(120_000);
			while (ends.length) {
				ends.shift()!();
				await new Promise((r) => setTimeout(r, 0));
			}
			await uptimeSettled();
			watchQueue(state.db!);
			expect(state.fired.map((f) => f.kind)).toEqual(['uptime.late']);
			vi.setSystemTime(t(20));
			watchQueue(state.db!);
			expect(state.resolved.map((f) => f.kind)).toContain('uptime.late');
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('the percents of the page', () => {
	// regression: a check that asks something else showed the old figures for twenty seconds more
	it('are not kept past a change of what a check asks', async () => {
		const { forgetPercents, uptimePercentsKept } = await import('./history.js');
		forgetPercents();
		const none: ReturnType<typeof uptimePercentsKept> = new Map();
		const read = vi.fn(() => none);
		uptimePercentsKept(1000, read);
		uptimePercentsKept(1001, read);
		expect(read).toHaveBeenCalledTimes(1);
		state.db!.update(uptimeCheck).set({ historyFrom: '2026-12-31T00:00:00.000Z' }).run();
		uptimePercentsKept(1002, read);
		expect(read).toHaveBeenCalledTimes(2);
		forgetPercents();
	});

	it('are summed once for the loads of twenty seconds, and again after a check run by hand', async () => {
		const { forgetPercents, uptimePercentsKept, PERCENTS_KEEP_MS } = await import('./history.js');
		forgetPercents();
		const value: ReturnType<typeof uptimePercentsKept> = new Map();
		const read = vi.fn(() => value);
		uptimePercentsKept(1000, read);
		uptimePercentsKept(1000 + PERCENTS_KEEP_MS - 1, read);
		expect(read).toHaveBeenCalledTimes(1);
		uptimePercentsKept(1000 + PERCENTS_KEEP_MS, read);
		expect(read).toHaveBeenCalledTimes(2);
		forgetPercents();
		uptimePercentsKept(1000 + PERCENTS_KEEP_MS + 1, read);
		expect(read).toHaveBeenCalledTimes(3);
		forgetPercents();
	});
});
