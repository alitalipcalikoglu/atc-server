import type { Db } from '#lib/server/db/index.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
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
import { saveSiteRules } from '#lib/server/sites/site-rules.js';
import { EMPTY_RULES } from '#lib/server/caddy/site-schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { DEFAULT_MAINTENANCE } from '#lib/server/platform/maintenance-settings.js';
import { setSetting } from '#lib/server/settings.js';
import { renderText, say } from '#lib/server/notify/text.js';
import {
	createCheck,
	deleteCheck,
	editUrlProblem,
	newCheckInput,
	newCheckProblem,
	updateCheck,
	getCheck,
	listChecks,
	setCheckEnabled,
	siteUrl,
	syncChecks,
	urlProblem
} from '#lib/server/uptime/checks.js';
import { behindSite } from '#lib/server/uptime/checks.js';
import {
	realProbe,
	judge,
	nextState,
	runCheck,
	watchDns,
	type Prober
} from '#lib/server/uptime/probe.js';
import {
	isDue,
	runDueChecks as queueDueChecks,
	uptimeSettled,
	uptimeQueue,
	watchQueue
} from '#lib/server/uptime/queue.js';
import { effectiveInterval } from '#lib/server/uptime/checks.js';
import {
	pruneSamples,
	rollupHours,
	uptimeHistory,
	uptimeRange,
	uptimePercents,
	unseenIn
} from '#lib/server/uptime/history.js';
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

describe('targets', () => {
	// user request: nothing is monitored unless the user adds it
	it('adds no check on its own, takes the site own address and drops the check with the site', () => {
		createSite(siteInput.parse({ name: 'Shop', domains: 'shop.test', kind: 'static' }), state.db!);
		syncChecks();
		expect(listChecks()).toMatchObject([
			{
				id: blog,
				name: 'Blog',
				url: 'https://blog.test/',
				urlCustom: false,
				enabled: true,
				state: 'unknown'
			}
		]);
		expect(siteUrl({ domains: '["a.test"]', tls: 'none' })).toBe('http://a.test/');
		state.db!.delete(site).where(eq(site.id, 'blog')).run();
		syncChecks();
		expect(listChecks()).toEqual([]);
	});

	// regression: a site whose first domain is a wildcard was asked at `*.x`, which no resolver knows
	it('asks a whole name of a site with wildcards, and takes the names a wildcard covers', () => {
		expect(siteUrl({ domains: '["*.a.test","a.test"]', tls: 'auto' })).toBe('https://a.test/');
		expect(siteUrl({ domains: '["*.a.test"]', tls: 'auto' })).toBe('https://www.a.test/');
		createSite(
			siteInput.parse({ name: 'Wild', domains: '*.wild.test', kind: 'static' }),
			state.db!
		);
		const row = { targetKind: 'site' as const, targetId: 'wild' };
		expect(urlProblem(row, 'https://shop.wild.test/')).toBeNull();
		expect(urlProblem(row, 'https://a.b.wild.test/')).toBe('host');
		expect(urlProblem(row, 'https://wild.test/')).toBe('host');
	});

	// regression: the maintenance page, switched on by hand, was told as a site that is down
	it('does not watch a site while it shows its maintenance page', () => {
		saveSiteRules('blog', { ...EMPTY_RULES, maintenance: { on: true, message: '' } }, state.db!);
		syncChecks();
		expect(getCheck(blog)).toMatchObject({ enabled: true, targetOn: false });
		saveSiteRules('blog', EMPTY_RULES, state.db!);
		syncChecks();
		expect(getCheck(blog)).toMatchObject({ targetOn: true });
	});

	// regression: a check kept its first address after the site's domain changed and
	// went on checking a site that was taken offline
	it('follows a changed domain and an unpublished site, but keeps an address the user set', () => {
		syncChecks();
		state.db!.update(uptimeCheck).set({ state: 'down', failures: 3 }).run();
		state.db!.update(site).set({ domains: '["new.test","www.new.test"]' }).run();
		syncChecks();
		expect(getCheck(blog)).toMatchObject({
			url: 'https://new.test/',
			state: 'unknown',
			failures: 0
		});
		expect(state.resolved).toHaveLength(1);

		const input = {
			id: blog,
			name: '',
			url: 'https://www.new.test/health',
			interval: 5,
			timeout: 10
		};
		updateCheck({ ...input, downAfter: 2, expectStatus: null, keyword: null });
		state.db!.update(site).set({ domains: '["www.new.test","new.test"]' }).run();
		syncChecks();
		expect(getCheck(blog)).toMatchObject({
			url: 'https://www.new.test/health',
			urlCustom: true
		});
		// the user's address left the site: back to the site's own
		state.db!.update(site).set({ domains: '["other.test"]' }).run();
		syncChecks();
		expect(getCheck(blog)).toMatchObject({ url: 'https://other.test/', urlCustom: false });

		state.db!.update(site).set({ enabled: false }).run();
		syncChecks();
		expect(getCheck(blog)).toMatchObject({ targetOn: false, enabled: true });
		expect(isDue(getCheck(blog)!, new Date())).toBe(false);
		state.db!.update(site).set({ enabled: true }).run();
		syncChecks();
		expect(isDue(getCheck(blog)!, new Date())).toBe(true);
	});

	it('adds a check for a site, an app or a public address, and deletes it', () => {
		expect(addCheck({ kind: 'site', target: 'gone' }).problem).toBe('target');
		expect(addCheck({ kind: 'site', target: 'blog', url: 'https://evil.test/' }).problem).toBe(
			'host'
		);
		expect(addCheck({ kind: 'url' }).problem).toBe('invalid');
		const status = addCheck({ kind: 'url', url: 'https://status.example.com/ping', name: '' });
		expect(status.problem).toBeNull();
		const id = status.add();
		expect(getCheck(id)).toMatchObject({
			targetKind: 'url',
			targetId: '',
			name: 'status.example.com',
			url: 'https://status.example.com/ping'
		});
		// an address check is not tied to anything on this server: a sync leaves it alone
		syncChecks();
		expect(getCheck(id)).toBeDefined();
		const own = addCheck({
			kind: 'site',
			target: 'blog',
			name: 'Ana blog',
			url: 'https://www.blog.test/s'
		});
		expect(getCheck(own.add())).toMatchObject({ name: 'Ana blog', urlCustom: true });
		state
			.db!.insert(uptimeSample)
			.values({ checkId: id, at: new Date().toISOString(), ok: true, ms: 1, status: 200 })
			.run();
		state.db!.update(uptimeCheck).set({ state: 'down' }).where(eq(uptimeCheck.id, id)).run();
		expect(deleteCheck(id)).toBe(true);
		expect(getCheck(id)).toBeUndefined();
		expect(state.db!.select().from(uptimeSample).all()).toEqual([]);
		expect(state.resolved).toHaveLength(1);
		expect(deleteCheck(id)).toBe(false);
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
		// any address is allowed for an address check: the request itself refuses private ones
		expect(urlProblem({ targetKind: 'url', targetId: '' }, 'https://evil.test/')).toBeNull();
		expect(urlProblem({ targetKind: 'app', targetId: 'none' }, 'http://127.0.0.1:3000/')).toBe(
			'host'
		);
	});

	// regression: a site check added with an empty address used the site's own, but
	// saving it again with the field still empty failed as invalid settings
	it('takes an empty address on edit as the site or app own one, but not for an address check', () => {
		expect(editUrlProblem({ targetKind: 'site', targetId: 'blog' }, '')).toBeNull();
		expect(editUrlProblem({ targetKind: 'app', targetId: 'shop' }, '')).toBeNull();
		expect(editUrlProblem({ targetKind: 'url', targetId: '' }, '')).toBe('invalid');
		expect(editUrlProblem({ targetKind: 'site', targetId: 'blog' }, 'https://evil.test/')).toBe(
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
		expect(judge({ expectStatus: null, keyword: 'Welcome' }, 200, 'Oops')).toEqual(
			say('keyword_missing')
		);
	});

	// regression: a site with a password answered 401 with nothing behind it, and counted as up
	it('asks what is behind a password or an address list', async () => {
		const srv = createServer((_req, res) => void res.writeHead(401).end());
		await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
		const behind = createServer((_req, res) => void res.writeHead(200).end('ok'));
		await new Promise<void>((r) => behind.listen(0, '127.0.0.1', r));
		const portOf = (s: typeof srv) => (s.address() as AddressInfo).port;
		try {
			createSite(
				siteInput.parse({
					name: 'Kapali',
					domains: 'kapali.test',
					kind: 'proxy',
					upstream: `127.0.0.1:${portOf(behind)}`
				}),
				state.db!
			);
			const row = {
				url: `http://127.0.0.1:${portOf(srv)}/`,
				timeoutMs: 3000,
				expectStatus: null,
				keyword: null,
				targetKind: 'site',
				targetId: 'kapali'
			} as unknown as Parameters<typeof realProbe>[0];
			expect(await realProbe(row)).toMatchObject({ ok: true, status: 200 });
			// regression: a path that begins with two slashes named the server the question went to
			const away = { ...row, url: `${row.url}/elsewhere.test:1/x?y=1` };
			expect(new URL(behindSite(away, state.db!)!).host).toBe(`127.0.0.1:${portOf(behind)}`);
			expect(await realProbe(away)).toMatchObject({ ok: true, status: 200 });
			await new Promise((r) => behind.close(r));
			expect(await realProbe(row)).toMatchObject({ ok: false });
		} finally {
			srv.close();
			behind.close();
		}
	});

	// regression: judge() took a 3xx as up but safeFetch threw on it, so a healthy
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
			expect(r.error && renderText(r.error)).toContain('https://example.test/login');
		} finally {
			srv.close();
		}
	});

	it('counts as down only after the set failures in a row and as up after one success', () => {
		const two = { downAfter: 2 };
		expect(nextState({ ...two, state: 'up', failures: 0 }, false)).toEqual({
			state: 'up',
			failures: 1
		});
		expect(nextState({ ...two, state: 'up', failures: 1 }, false)).toEqual({
			state: 'down',
			failures: 2
		});
		expect(nextState({ ...two, state: 'down', failures: 5 }, true)).toEqual({
			state: 'up',
			failures: 0
		});
		// user request: how many failures make an outage is set per monitor
		expect(nextState({ downAfter: 1, state: 'up', failures: 0 }, false).state).toBe('down');
		expect(nextState({ downAfter: 3, state: 'up', failures: 1 }, false).state).toBe('up');
		expect(nextState({ downAfter: 3, state: 'up', failures: 2 }, false).state).toBe('down');
		expect(nextState({ ...two, state: 'unknown', failures: 0 }, false)).toEqual({
			state: 'unknown',
			failures: 1
		});
	});

	it('is due when it never ran or its interval passed', () => {
		const now = new Date('2026-12-19T10:00:00Z');
		const live = {
			state: 'up',
			failures: 0,
			downAfter: 2,
			lastStatus: 200,
			lastMs: 80,
			timeoutMs: 10_000
		} as const;
		expect(
			isDue({ ...live, enabled: true, targetOn: true, lastAt: null, intervalMin: 5 }, now)
		).toBe(true);
		expect(
			isDue(
				{ ...live, enabled: true, targetOn: true, lastAt: '2026-12-19T09:57:00Z', intervalMin: 5 },
				now
			)
		).toBe(false);
		// a tick a few seconds early still runs it
		expect(
			isDue(
				{ ...live, enabled: true, targetOn: true, lastAt: '2026-12-19T09:55:03Z', intervalMin: 5 },
				now
			)
		).toBe(true);
		expect(
			isDue({ ...live, enabled: false, targetOn: true, lastAt: null, intervalMin: 1 }, now)
		).toBe(false);
	});

	// regression: hundreds of dead targets that let every request run into its timeout were asked
	// every minute and kept the worker pool full, so the live ones were checked late
	it('asks a down target that never answers further and further apart, up to 15 minutes', () => {
		const silent = {
			intervalMin: 1,
			state: 'down',
			downAfter: 2,
			lastStatus: null,
			lastMs: 10_000,
			timeoutMs: 10_000
		} as const;
		expect(
			[2, 3, 4, 5, 6, 9].map((failures) => effectiveInterval({ ...silent, failures }))
		).toEqual([1, 2, 4, 8, 15, 15]);
		// one that answers, even with an error, or refuses at once, keeps its interval
		expect(effectiveInterval({ ...silent, failures: 6, lastStatus: 500, lastMs: 40 })).toBe(1);
		expect(effectiveInterval({ ...silent, failures: 6, lastMs: 3 })).toBe(1);
		// not down yet: its interval
		expect(effectiveInterval({ ...silent, state: 'up', failures: 1 })).toBe(1);
		// a long interval is never shortened
		expect(effectiveInterval({ ...silent, intervalMin: 30, failures: 9 })).toBe(30);
		const now = new Date('2026-12-19T10:00:00Z');
		const last = { enabled: true, targetOn: true, lastAt: '2026-12-19T09:52:00Z' };
		expect(isDue({ ...last, ...silent, failures: 6 }, now)).toBe(false);
		expect(isDue({ ...last, ...silent, failures: 5 }, now)).toBe(true);
	});
});

describe('running checks', () => {
	it('notifies once when a site stops responding and once when it is back', async () => {
		syncChecks();
		await runCheck(getCheck(blog)!, up);
		await runCheck(getCheck(blog)!, down);
		expect(state.fired).toEqual([]);
		await runCheck(getCheck(blog)!, down);
		await runCheck(getCheck(blog)!, down);
		expect(state.fired).toEqual([
			{ kind: 'site.down', key: blog, title: say('site_down', { name: 'Blog' }) }
		]);
		expect(getCheck(blog)).toMatchObject({ state: 'down', lastError: 'timeout' });
		await runCheck(getCheck(blog)!, up);
		expect(state.resolved).toEqual([
			{ kind: 'site.down', key: blog, title: say('site_up', { name: 'Blog' }) }
		]);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(5);
	});

	// regression: the state was stored and its alert was not; the next look found no change to tell
	it('stores the state and its alert together or not at all', async () => {
		await runCheck(getCheck(blog)!, down);
		state.refuse = true;
		await runCheck(getCheck(blog)!, down).catch(() => undefined);
		state.refuse = false;
		expect(getCheck(blog)).toMatchObject({ state: 'unknown', failures: 1 });
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(1);
		await runCheck(getCheck(blog)!, down);
		expect(state.fired).toHaveLength(1);
	});

	// regression: the minute task and "check now" ran the same check side by side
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
		const row = getCheck(blog)!;
		const a = runCheck(row, slow);
		const b = runCheck(row, slow);
		release();
		expect(await a).toEqual(await b);
		expect(calls).toBe(1);
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(1);
		expect(getCheck(blog)!.failures).toBe(1);
		// after it ended, a new run starts again
		await runCheck(getCheck(blog)!, slow);
		expect(calls).toBe(2);
	});

	// regression: a check that ran while its expected status, keyword or timeout was
	// changed recorded the answer judged by the old settings
	it('does not record an answer taken with settings changed since', async () => {
		syncChecks();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const slow = async () => {
			await gate;
			return { ok: false, status: 404, ms: 5, error: 'HTTP 404' };
		};
		const a = runCheck(getCheck(blog)!, slow);
		state.db!.update(uptimeCheck).set({ expectStatus: 404 }).where(eq(uptimeCheck.id, blog)).run();
		// "check now" after the change does not join the old probe: it asks again
		let fresh = 0;
		const b = runCheck(getCheck(blog)!, () => {
			fresh++;
			return Promise.resolve({ ok: true, status: 404, ms: 5, error: null });
		});
		release();
		await a;
		expect((await b).ok).toBe(true);
		expect(fresh).toBe(1);
		const samples = state.db!.select().from(uptimeSample).all();
		expect(samples.map((s) => s.ok)).toEqual([true]);
		expect(getCheck(blog)!.failures).toBe(0);
		for (const change of [{ keyword: 'Welcome' }, { timeoutMs: 3_000 }]) {
			let go!: () => void;
			const wait = new Promise<void>((r) => (go = r));
			const run = runCheck(getCheck(blog)!, async () => {
				await wait;
				return { ok: false, status: 500, ms: 5, error: 'HTTP 500' };
			});
			state.db!.update(uptimeCheck).set(change).where(eq(uptimeCheck.id, blog)).run();
			go();
			await run;
		}
		expect(state.db!.select().from(uptimeSample).all()).toHaveLength(1);
	});

	it('runs only due checks, and pausing a down check resolves its alert', async () => {
		const now = new Date();
		expect(await runDueChecks(down, state.db!, now)).toBe(1);
		expect(await runDueChecks(down, state.db!, now)).toBe(0);
		state.db!.update(uptimeCheck).set({ lastAt: null }).run();
		await runDueChecks(down, state.db!, now);
		expect(getCheck(blog)!.state).toBe('down');
		setCheckEnabled(blog, false);
		expect(getCheck(blog)).toMatchObject({ enabled: false, state: 'unknown' });
		expect(state.resolved).toHaveLength(1);
		state.db!.update(uptimeCheck).set({ lastAt: null }).run();
		expect(await runDueChecks(down, state.db!, now)).toBe(0);
	});

	// regression: the state was forgotten with the old address and its critical alert stayed open
	it('closes the alert of an address it no longer looks at', async () => {
		syncChecks();
		const now = new Date('2026-12-19T12:00:00Z');
		const down: Prober = () =>
			Promise.resolve({ ok: false, status: null, ms: 0, error: 'refused' });
		for (let i = 0; i < 5; i++) {
			state.db!.update(uptimeCheck).set({ lastAt: null }).run();
			await runDueChecks(down, state.db!, now);
		}
		const row = getCheck(blog)!;
		expect(row.state).toBe('down');
		const input = {
			id: blog,
			name: row.name,
			interval: row.intervalMin,
			downAfter: row.downAfter,
			timeout: 10,
			expectStatus: null,
			keyword: null
		};
		updateCheck({ ...input, url: row.url });
		expect(state.resolved).toHaveLength(0);
		// regression: judged by other rules, it stayed down with the failure the old rules had found
		updateCheck({ ...input, url: row.url, expectStatus: 401 });
		expect(getCheck(blog)).toMatchObject({ state: 'unknown', lastError: null, lastAt: null });
		expect(state.resolved.map((r) => r.title)).toEqual([say('watch_changed', { url: row.url })]);
		state.db!.update(uptimeCheck).set({ state: 'down', lastStatus: 500, lastMs: 9 }).run();
		updateCheck({ ...input, url: 'https://elsewhere.example.com' });
		expect(getCheck(blog)).toMatchObject({ state: 'unknown', lastStatus: null, lastMs: null });
		expect(state.resolved).toHaveLength(2);
	});
});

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
		const points = uptimeHistory(blog, '24h', state.db!, now);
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
		expect(uptimeHistory(blog, '7d', state.db!, now).map((p) => p.up)).toEqual([0, 75]);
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
			unmeasured: true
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

// regression: the sums behind the Uptime page ran on the main thread at every load
describe('a check and its alert', () => {
	// regression: with the state written and the alert not, no later look found a change to close it
	it('change together or not at all when the check is edited, paused, moved or deleted', () => {
		const input = {
			...{ id: blog, name: '', url: 'https://www.blog.test/x', interval: 5, timeout: 10 },
			...{ downAfter: 2, expectStatus: null, keyword: null }
		};
		const moved = () => {
			state.db!.update(site).set({ domains: '["elsewhere.test"]' }).run();
			syncChecks();
		};
		for (const work of [
			() => updateCheck({ ...input, expectStatus: 418 }),
			() => setCheckEnabled(blog, false),
			() => deleteCheck(blog),
			moved
		]) {
			state.db!.update(uptimeCheck).set({ state: 'down' }).run();
			const before = getCheck(blog);
			state.refuse = true;
			expect(work).toThrow();
			state.refuse = false;
			expect(getCheck(blog)).toEqual(before);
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
