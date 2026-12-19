import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	fired: [] as { kind: string; key: string; title: string }[],
	resolved: [] as { kind: string; key: string; title: string }[]
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: (kind: string, key: string, input: { title: string }) =>
		state.fired.push({ kind, key, title: input.title }),
	resolve: (kind: string, key: string, input: { title: string }) =>
		state.resolved.push({ kind, key, title: input.title })
}));

import { site, uptimeCheck, uptimeSample } from './db/schema.js';
import { createSite, siteInput } from './sites.js';
import {
	realProbe,
	updateCheck,
	getCheck,
	isDue,
	judge,
	listChecks,
	nextState,
	pruneSamples,
	runCheck,
	runDueChecks,
	setCheckEnabled,
	siteUrl,
	syncChecks,
	uptimeHistory,
	uptimePercents,
	urlProblem,
	type Prober
} from './uptime.js';

const up: Prober = () => Promise.resolve({ ok: true, status: 200, ms: 120, error: null });
const down: Prober = () =>
	Promise.resolve({ ok: false, status: null, ms: 10_000, error: 'timeout' });

beforeEach(() => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
	state.fired.length = 0;
	state.resolved.length = 0;
	createSite(
		siteInput.parse({ name: 'Blog', domains: 'blog.test, www.blog.test', kind: 'static' }),
		state.db
	);
});

describe('targets', () => {
	it('creates a check for every site, on when the site is on, and drops it with the site', () => {
		syncChecks();
		expect(listChecks()).toMatchObject([
			{ id: 'site:blog', url: 'https://blog.test/', enabled: true, state: 'unknown' }
		]);
		expect(siteUrl({ domains: '["a.test"]', tls: 'none' })).toBe('http://a.test/');
		state.db!.delete(site).where(eq(site.id, 'blog')).run();
		syncChecks();
		expect(listChecks()).toEqual([]);
	});

	// regression (user report): a check kept its first address after the site's domain changed and
	// went on checking a site that was taken offline
	it('follows a changed domain and an unpublished site, but keeps an address the user set', () => {
		syncChecks();
		state.db!.update(uptimeCheck).set({ state: 'down', failures: 3 }).run();
		state.db!.update(site).set({ domains: '["new.test","www.new.test"]' }).run();
		syncChecks();
		expect(getCheck('site:blog')).toMatchObject({
			url: 'https://new.test/',
			state: 'unknown',
			failures: 0
		});
		expect(state.resolved).toHaveLength(1);

		const input = { id: 'site:blog', url: 'https://www.new.test/health', interval: 5, timeout: 10 };
		updateCheck({ ...input, expectStatus: null, keyword: null });
		state.db!.update(site).set({ domains: '["www.new.test","new.test"]' }).run();
		syncChecks();
		expect(getCheck('site:blog')).toMatchObject({
			url: 'https://www.new.test/health',
			urlCustom: true
		});
		// the user's address left the site: back to the site's own
		state.db!.update(site).set({ domains: '["other.test"]' }).run();
		syncChecks();
		expect(getCheck('site:blog')).toMatchObject({ url: 'https://other.test/', urlCustom: false });

		state.db!.update(site).set({ enabled: false }).run();
		syncChecks();
		expect(getCheck('site:blog')).toMatchObject({ targetOn: false, enabled: true });
		expect(isDue(getCheck('site:blog')!, new Date())).toBe(false);
		state.db!.update(site).set({ enabled: true }).run();
		syncChecks();
		expect(isDue(getCheck('site:blog')!, new Date())).toBe(true);
	});

	it('only takes the site own domains and the app own port as addresses', () => {
		const row = { targetKind: 'site' as const, targetId: 'blog' };
		expect(urlProblem(row, 'https://www.blog.test/health')).toBeNull();
		expect(urlProblem(row, 'http://blog.test/')).toBeNull();
		expect(urlProblem(row, 'https://evil.test/')).toBe('host');
		expect(urlProblem(row, 'https://blog.test.evil.test/')).toBe('host');
		expect(urlProblem(row, 'http://169.254.169.254/')).toBe('host');
		expect(urlProblem(row, 'ftp://blog.test/')).toBe('invalid');
		expect(urlProblem(row, 'https://user:pw@blog.test/')).toBe('invalid');
		expect(urlProblem(row, 'not a url')).toBe('invalid');
		expect(urlProblem({ targetKind: 'app', targetId: 'none' }, 'http://127.0.0.1:3000/')).toBe(
			'host'
		);
	});
});

describe('judging an answer', () => {
	it('takes any answer below 500, or exactly the expected status, and needs the keyword', () => {
		const plain = { expectStatus: null, keyword: null };
		expect(judge(plain, 200, '')).toBeNull();
		expect(judge(plain, 301, '')).toBeNull();
		// an API without a root page and a password-protected site are up
		expect(judge(plain, 404, '')).toBeNull();
		expect(judge(plain, 401, '')).toBeNull();
		expect(judge(plain, 500, '')).toBe('HTTP 500');
		expect(judge(plain, 503, '')).toBe('HTTP 503');
		expect(judge({ expectStatus: 401, keyword: null }, 401, '')).toBeNull();
		expect(judge({ expectStatus: 200, keyword: null }, 204, '')).toBe('HTTP 204');
		expect(judge({ expectStatus: null, keyword: 'Welcome' }, 200, '<h1>Welcome</h1>')).toBeNull();
		expect(judge({ expectStatus: null, keyword: 'Welcome' }, 200, 'Oops')).toBe(
			'keyword not found'
		);
	});

	// regression (user report): judge() took a 3xx as up but safeFetch threw on it, so a healthy
	// site that redirects (http → https, / → /login) was marked down
	it('takes a redirecting site as up without following it', async () => {
		const srv = createServer((req, res) => {
			res.writeHead(301, { location: 'https://example.test/login' }).end();
		});
		await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
		try {
			const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`;
			const check = { url, timeoutMs: 3000, expectStatus: null, keyword: null };
			const row = check as unknown as Parameters<typeof realProbe>[0];
			expect(await realProbe(row)).toMatchObject({ ok: true, status: 301, error: null });
			const keyword = { ...check, keyword: 'Welcome' } as unknown as typeof row;
			const r = await realProbe(keyword);
			expect(r.ok).toBe(false);
			expect(r.error).toContain('redirect to https://example.test/login');
		} finally {
			srv.close();
		}
	});

	it('counts as down only after two failures in a row and as up after one success', () => {
		expect(nextState({ state: 'up', failures: 0 }, false)).toEqual({ state: 'up', failures: 1 });
		expect(nextState({ state: 'up', failures: 1 }, false)).toEqual({ state: 'down', failures: 2 });
		expect(nextState({ state: 'down', failures: 5 }, true)).toEqual({ state: 'up', failures: 0 });
		expect(nextState({ state: 'unknown', failures: 0 }, false)).toEqual({
			state: 'unknown',
			failures: 1
		});
	});

	it('is due when it never ran or its interval passed', () => {
		const now = new Date('2026-12-19T10:00:00Z');
		expect(isDue({ enabled: true, targetOn: true, lastAt: null, intervalMin: 5 }, now)).toBe(true);
		expect(
			isDue({ enabled: true, targetOn: true, lastAt: '2026-12-19T09:57:00Z', intervalMin: 5 }, now)
		).toBe(false);
		// a tick a few seconds early still runs it
		expect(
			isDue({ enabled: true, targetOn: true, lastAt: '2026-12-19T09:55:03Z', intervalMin: 5 }, now)
		).toBe(true);
		expect(isDue({ enabled: false, targetOn: true, lastAt: null, intervalMin: 1 }, now)).toBe(
			false
		);
	});
});

describe('running checks', () => {
	it('notifies once when a site stops responding and once when it is back', async () => {
		syncChecks();
		await runCheck(getCheck('site:blog')!, up);
		await runCheck(getCheck('site:blog')!, down);
		expect(state.fired).toEqual([]);
		await runCheck(getCheck('site:blog')!, down);
		await runCheck(getCheck('site:blog')!, down);
		expect(state.fired).toEqual([
			{ kind: 'site.down', key: 'site:blog', title: 'Blog is not responding' }
		]);
		expect(getCheck('site:blog')).toMatchObject({ state: 'down', lastError: 'timeout' });
		await runCheck(getCheck('site:blog')!, up);
		expect(state.resolved).toEqual([
			{ kind: 'site.down', key: 'site:blog', title: 'Blog is responding again' }
		]);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(5);
	});

	// regression (user report): the minute task and "check now" ran the same check side by side
	it('runs a check once when it is started twice at the same time', async () => {
		syncChecks();
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const slow = async () => {
			calls++;
			await gate;
			return { ok: false, status: 503, ms: 5, error: 'HTTP 503' };
		};
		const row = getCheck('site:blog')!;
		const a = runCheck(row, slow);
		const b = runCheck(row, slow);
		release();
		expect(await a).toEqual(await b);
		expect(calls).toBe(1);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(1);
		expect(getCheck('site:blog')!.failures).toBe(1);
		// after it ended, a new run starts again
		await runCheck(getCheck('site:blog')!, slow);
		expect(calls).toBe(2);
	});

	it('runs only due checks, and pausing a down check resolves its alert', async () => {
		const now = new Date();
		expect(await runDueChecks(down, state.db!, now)).toBe(1);
		expect(await runDueChecks(down, state.db!, now)).toBe(0);
		state.db!.update(uptimeCheck).set({ lastAt: null }).run();
		await runDueChecks(down, state.db!, now);
		expect(getCheck('site:blog')!.state).toBe('down');
		setCheckEnabled('site:blog', false);
		expect(getCheck('site:blog')).toMatchObject({ enabled: false, state: 'unknown' });
		expect(state.resolved).toHaveLength(1);
		state.db!.update(uptimeCheck).set({ lastAt: null }).run();
		expect(await runDueChecks(down, state.db!, now)).toBe(0);
	});
});

describe('history', () => {
	it('reports uptime per range, buckets the chart and forgets old samples', () => {
		syncChecks();
		const now = new Date('2026-12-19T12:00:00Z');
		const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
		const add = (minutesAgo: number, ok: boolean, ms: number) =>
			state
				.db!.insert(uptimeSample)
				.values({ checkId: 'site:blog', at: at(minutesAgo), ok, ms, status: ok ? 200 : null })
				.run();
		add(1, true, 100);
		add(2, true, 300);
		add(3, false, 10_000);
		add(4, true, 200);
		add(3 * 24 * 60, false, 0);
		add(40 * 24 * 60, true, 50);
		expect(uptimePercents(state.db!, now).get('site:blog')).toEqual({
			'24h': 75,
			'7d': 60,
			'30d': 60
		});
		const points = uptimeHistory('site:blog', '24h', state.db!, now);
		// the four recent ones share one 5-minute bucket: failures are left out of the average
		expect(points).toEqual([{ at: '2026-12-19T11:55:00.000Z', ms: 200, up: 75 }]);
		pruneSamples(state.db!, now);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(5);
	});
});
