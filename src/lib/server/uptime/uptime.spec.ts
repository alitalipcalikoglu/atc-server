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

import { site, uptimeCheck, uptimeSample } from '#lib/server/db/schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { renderText, say } from '#lib/server/notify/text.js';
import {
	createCheck,
	deleteCheck,
	newCheckInput,
	newCheckProblem,
	updateCheck,
	getCheck,
	setCheckEnabled,
	syncChecks
} from '#lib/server/uptime/checks.js';
import { behindSite } from '#lib/server/uptime/checks.js';
import { realProbe, judge, nextState, runCheck, type Prober } from '#lib/server/uptime/probe.js';
import { isDue, runDueChecks as queueDueChecks, uptimeSettled } from '#lib/server/uptime/queue.js';
import { effectiveInterval } from '#lib/server/uptime/checks.js';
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
