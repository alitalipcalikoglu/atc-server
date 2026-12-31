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
import { saveSiteRules } from '#lib/server/sites/site-rules.js';
import { EMPTY_RULES } from '#lib/server/caddy/site-schema.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import {
	createCheck,
	deleteCheck,
	editUrlProblem,
	newCheckInput,
	newCheckProblem,
	updateCheck,
	getCheck,
	listChecks,
	siteUrl,
	syncChecks,
	urlProblem
} from '#lib/server/uptime/checks.js';
import { isDue } from '#lib/server/uptime/queue.js';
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
