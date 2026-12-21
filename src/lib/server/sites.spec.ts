import { describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { app } from './db/schema.js';
import {
	applyCaddyOnBoot,
	applyVpnOnBoot,
	buildCaddyConfig,
	createSite,
	sitesPage,
	deleteSite,
	domainConflicts,
	domainsField,
	getSite,
	listSites,
	panelSite,
	putSiteBack,
	setSiteEnabled,
	setSiteTls,
	siteInput,
	SiteError,
	slugify,
	toCaddySites,
	updateSite
} from './sites.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

describe('sites', () => {
	it('slugifies turkish names', () => {
		expect(slugify('Blog Sitesi')).toBe('blog-sitesi');
		expect(slugify('Çağrı Şöyle Üç')).toBe('cagri-soyle-uc');
		expect(slugify('--x--')).toBe('x');
	});
	it('parses a domains textarea', () => {
		expect(
			domainsField.parse('Example.com\nwww.example.com, blog.example.com example.com')
		).toEqual(['example.com', 'www.example.com', 'blog.example.com']);
		expect(domainsField.safeParse('not a domain').success).toBe(false);
	});
	it('validates kind-specific fields', () => {
		expect(siteInput.safeParse({ name: 'x', domains: 'a.test', kind: 'proxy' }).success).toBe(
			false
		);
		expect(
			siteInput.safeParse({
				name: 'x',
				domains: 'a.test',
				kind: 'proxy',
				upstream: '127.0.0.1:4000'
			}).success
		).toBe(true);
		expect(
			siteInput.safeParse({ name: 'x', domains: 'a.test', kind: 'app', appId: '' }).success
		).toBe(false);
	});
	it('derives the panel route from ORIGIN', () => {
		expect(panelSite('https://panel.example.com', 3900)).toEqual({
			domain: 'panel.example.com',
			port: 3900,
			tls: true
		});
		expect(panelSite('http://10.0.0.5', 3900)).toEqual({ domain: null, port: 3900, tls: false });
		expect(panelSite(undefined, 3900)).toEqual({ domain: null, port: 3900, tls: false });
	});
	// the REST API read every site to send one page of them
	it('reads one page of sites from the database, with the count of all', () => {
		const db = freshDb();
		for (const n of ['Delta', 'Alfa', 'Charlie', 'Bravo', 'Echo'])
			createSite(
				siteInput.parse({ name: n, domains: `${n.toLowerCase()}.test`, kind: 'static' }),
				db
			);
		const page = sitesPage({ limit: 2, offset: 1 }, db);
		expect(page.total).toBe(5);
		expect(page.rows.map((r) => r.name)).toEqual(['Bravo', 'Charlie']);
		expect(sitesPage({ limit: 10, offset: 5 }, db).rows).toEqual([]);
	});

	it('keeps the word on checking an https upstream only when it differs from its address', () => {
		const db = freshDb();
		const make = (name: string, upstream: string, upstreamVerify: boolean) =>
			createSite(
				siteInput.parse({ name, domains: `${name}.test`, kind: 'proxy', upstream, upstreamVerify }),
				db
			).upstreamVerify;
		expect(make('nas', 'https://192.168.1.10:8006', false)).toBeNull();
		expect(make('nas2', 'https://192.168.1.10:8006', true)).toBe(true);
		expect(make('shop', 'https://shop.example.com:443', true)).toBeNull();
		expect(make('shop2', 'https://shop.example.com:443', false)).toBe(false);
		expect(
			toCaddySites([getSite('shop2', db)!, getSite('shop', db)!], []).map((s) => s.verify)
		).toEqual([false, undefined]);
	});

	it('creates, updates, toggles and deletes sites with unique slugs and domains', () => {
		const db = freshDb();
		const a = createSite(
			siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }),
			db
		);
		expect(a.id).toBe('blog');
		expect(a.root).toBe('/srv/sites/blog/current');
		const b = createSite(
			siteInput.parse({
				name: 'Blog',
				domains: 'blog2.test',
				kind: 'proxy',
				upstream: '127.0.0.1:4001'
			}),
			db
		);
		expect(b.id).toBe('blog-2');
		expect(() =>
			createSite(siteInput.parse({ name: 'Dup', domains: 'blog.test', kind: 'static' }), db)
		).toThrow(SiteError);
		expect(
			domainConflicts(
				['blog.test', 'new.test'],
				listSites(db),
				undefined,
				{ domain: 'new.test', port: 1, tls: true },
				db
			)
		).toEqual(['blog.test', 'new.test']);
		const upd = updateSite(
			'blog',
			siteInput.parse({
				name: 'Blog',
				domains: 'blog.test www.blog.test',
				kind: 'static',
				spa: true
			}),
			db
		);
		expect(JSON.parse(upd.domains)).toEqual(['blog.test', 'www.blog.test']);
		expect(upd.spa).toBe(true);
		setSiteEnabled('blog-2', false, db);
		expect(listSites(db).find((s) => s.id === 'blog-2')?.enabled).toBe(false);
		deleteSite('blog-2', db);
		expect(listSites(db)).toHaveLength(1);
	});
	it('renders app sites as proxies to the app port and the whole caddy config', () => {
		const db = freshDb();
		const now = new Date().toISOString();
		db.insert(app)
			.values({
				id: 'shop',
				name: 'Shop',
				user: 'app-shop',
				dir: '/srv/apps/shop',
				source: '{"kind":"archive"}',
				script: 'index.js',
				port: 4100,
				envEnc: 'x',
				recipe: '[]',
				createdAt: now,
				updatedAt: now
			})
			.run();
		createSite(
			siteInput.parse({ name: 'Shop', domains: 'shop.test', kind: 'app', appId: 'shop' }),
			db
		);
		expect(() =>
			createSite(
				siteInput.parse({ name: 'Ghost', domains: 'ghost.test', kind: 'app', appId: 'missing' }),
				db
			)
		).toThrow(SiteError);
		const sites = toCaddySites(listSites(db), [{ id: 'shop', port: 4100 }]);
		expect(sites).toEqual([
			{
				id: 'shop',
				domains: ['shop.test'],
				kind: 'proxy',
				upstream: '127.0.0.1:4100',
				tls: 'auto',
				spa: false,
				enabled: true
			}
		]);
		const json = JSON.stringify(buildCaddyConfig(db));
		expect(json).toContain('"site-shop"');
		expect(json).toContain('"127.0.0.1:4100"');
	});

	it('loads the sites into Caddy at start, waiting for a Caddy that is not up yet', async () => {
		let calls = 0;
		const apply = () =>
			++calls < 3 ? Promise.reject(new Error('caddy admin: ENOENT')) : Promise.resolve([]);
		expect(await applyCaddyOnBoot(apply, [1, 1, 1, 1])).toBe(true);
		expect(calls).toBe(3);
		expect(await applyCaddyOnBoot(() => Promise.reject(new Error('down')), [1, 1])).toBe(false);
	});

	// regression: after a full restore or on a new server the VPN came back only when its settings
	// were saved again; the panel now applies it from the database when it starts
	it('applies the VPN at start, trying again while the agent is not up', async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const done = applyVpnOnBoot(() =>
				++calls < 2 ? Promise.reject(new Error('agent down')) : Promise.resolve(true)
			);
			await vi.advanceTimersByTimeAsync(7_000);
			expect(await done).toBe(true);
			expect(calls).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	// concurrency report, race B: a rollback after Caddy refused undid a change saved meanwhile
	it('puts a site back only while it is still what the failed action wrote', () => {
		const db = freshDb();
		const before = createSite(
			siteInput.parse({ name: 'Shop', domains: 'shop.test', kind: 'static' }),
			db
		);
		vi.useFakeTimers({ now: new Date('2026-12-21T10:00:00Z'), toFake: ['Date'] });
		const written = updateSite(
			before.id,
			siteInput.parse({ name: 'Shop 2', domains: 'shop.test', kind: 'static' }),
			db
		);
		vi.setSystemTime(new Date('2026-12-21T10:00:01Z'));
		updateSite(
			before.id,
			siteInput.parse({ name: 'Shop 3', domains: 'shop.test', kind: 'static' }),
			db
		);
		vi.useRealTimers();
		expect(putSiteBack(before.id, before, written, db)).toBe(false);
		expect(getSite(before.id, db)?.name).toBe('Shop 3');
		const now = getSite(before.id, db);
		expect(putSiteBack(before.id, before, now, db)).toBe(true);
		expect(getSite(before.id, db)?.name).toBe('Shop');
		// after a delete: back, unless a site of that id was made meanwhile
		deleteSite(before.id, db);
		expect(putSiteBack(before.id, before, undefined, db)).toBe(true);
		expect(getSite(before.id, db)?.name).toBe('Shop');
	});

	// concurrency report, race A: a failed first certificate turned HTTPS off for domains set meanwhile
	it('turns HTTPS off after a failed certificate only for the domains it was asked for', () => {
		const db = freshDb();
		const row = createSite(
			siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }),
			db
		);
		updateSite(
			row.id,
			siteInput.parse({ name: 'Blog', domains: 'blog.example', kind: 'static' }),
			db
		);
		expect(setSiteTls(row.id, 'none', db, row.domains)).toBe(false);
		expect(getSite(row.id, db)?.tls).toBe('auto');
		expect(setSiteTls(row.id, 'none', db, getSite(row.id, db)!.domains)).toBe(true);
		expect(getSite(row.id, db)?.tls).toBe('none');
	});
});
