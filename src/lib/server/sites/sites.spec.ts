import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { app, site } from '#lib/server/db/schema.js';
import { openAlertCount } from '#lib/server/notify/events.js';
import { config } from '#lib/server/config.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';
import { ownAddresses } from '#lib/server/caddy/panel-target.js';
import { saveProxySettings } from './trusted-proxies.js';
import { getRule, saveRule } from '#lib/server/vpn/store.js';
import {
	applyCaddyOnBoot,
	CADDY_PIECE,
	handOver,
	loadSites,
	resetRefusedSites,
	caddyAfterUndo,
	caddyLater,
	keepCaddyLoaded,
	applyVpnOnBoot,
	buildCaddyConfig,
	tellUnreadableRules,
	unreadableRules,
	toCaddySites
} from '#lib/server/caddy/load.js';
import {
	createSite,
	sitesPage,
	deleteSite,
	domainsField,
	getSite,
	PANEL_TARGET,
	putSiteBack,
	setSiteEnabled,
	setSiteTls,
	siteInput,
	siteView,
	SiteError,
	updateSite
} from '#lib/server/sites/sites.js';
import { domainConflicts, panelSite, servedNames } from '#lib/server/sites/names.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { isDomain } from '#lib/store.js';
import { domainSchema, typedDomain } from '#lib/server/caddy/site-schema.js';
import { freeSlug, slugify } from '#lib/server/platform/slug.js';
import { testDb } from '#lib/server/db/db-testing.js';

// the pauses between two tries follow the clock of the test
vi.mock('node:timers/promises', () => ({
	setTimeout: (ms: number) => new Promise((r) => setTimeout(r, ms))
}));

/** How many sites a config answers for with 503: those Caddy did not take. */
const closedIn = (cfg: unknown): number =>
	JSON.stringify(cfg).split('"status_code":503').length - 1;

describe('sites', () => {
	it('slugifies turkish names', () => {
		expect(slugify('Blog Sitesi')).toBe('blog-sitesi');
		expect(slugify('Çağrı Şöyle Üç')).toBe('cagri-soyle-uc');
		expect(slugify('--x--')).toBe('x');
	});

	// regression: the store, the mail server and the backup service refused names the sites took
	it('takes a name with letters of other languages in every form', () => {
		expect(typedDomain(' Çiçek.com ')).toBe('xn--iek-1lab.com');
		expect(isDomain(typedDomain('çiçek.com'))).toBe(true);
		expect(isDomain('shop.xn--p1ai')).toBe(true);
		// no name at all stays as typed, for the check to refuse it
		expect(typedDomain('a b.com')).toBe('a b.com');
		for (const address of ['a.com/x', 'a.com?x', 'a.com#x', 'a%2eb.com', 'a.com\\x']) {
			expect(isDomain(typedDomain(address))).toBe(false);
			expect(domainSchema.safeParse(address).success).toBe(false);
		}
		for (const wrong of ['', 'a b.com', 'localhost', '-x.com', '*.x.com'])
			expect(isDomain(wrong)).toBe(false);
	});

	// regression: the number went behind a name of full length: an id no form took afterwards
	it('keeps an id with a number behind it as short as one without', () => {
		const long = 'a'.repeat(63);
		const second = freeSlug(long, (id) => id === long);
		expect(second).toBe(`${'a'.repeat(61)}-2`);
		expect(freeSlug(long, (id) => id === long || id === second)).toBe(`${'a'.repeat(61)}-3`);
		expect(freeSlug('blog', () => false)).toBe('blog');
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
	// regression: a site could be sent to the panel's own port, and the panel's sign-in was
	// open under that site's name whatever the panel's own access said
	it('refuses the port of the panel as the target of a site', () => {
		const port = config.PORT;
		const site = (upstream: string) =>
			siteInput.safeParse({ name: 'x', domains: 'a.test', kind: 'proxy', upstream });
		for (const upstream of [
			`127.0.0.1:${port}`,
			`localhost:${port}`,
			`http://127.1:${port}`,
			`https://127.0.0.1:${port}`,
			`${ownAddresses()[0]}:${port}`
		]) {
			const r = site(upstream);
			expect(r.success, upstream).toBe(false);
			expect(r.error?.issues[0]).toMatchObject({ path: ['upstream'], message: PANEL_TARGET });
		}
		// any other port of this server is a site like every other
		expect(site(`127.0.0.1:${port + 1}`).success).toBe(true);
		expect(site(`203.0.113.200:${port}`).success).toBe(true);
	});

	it('takes a target only with a port that exists, in the form as in the path rules', () => {
		const site = (upstream: string) =>
			siteInput.safeParse({ name: 'x', domains: 'a.test', kind: 'proxy', upstream });
		for (const upstream of ['10.0.0.5:0', '10.0.0.5:65536', '10.0.0.5:99999', 'https://a.test:0']) {
			const r = site(upstream);
			expect(r.success, upstream).toBe(false);
			expect(r.error?.issues[0]).toMatchObject({ path: ['upstream'], message: 'upstream' });
		}
		for (const upstream of ['10.0.0.5:1', '10.0.0.5:65535', 'https://a.test'])
			expect(site(upstream).success, upstream).toBe(true);
	});

	// regression: a name with letters outside ASCII was refused as written, and an
	// international ending even in its ASCII form
	it('keeps a name with other letters in its ASCII form and shows it as it was written', () => {
		const db = testDb();
		const input = siteInput.parse({
			name: 'Çiçek',
			domains: 'Çiçek.com, xn--iek-1lab.com *.çiçek.com пример.рф a.xn--p1ai',
			kind: 'static'
		});
		expect(input.domains).toEqual([
			// written twice, once in each form: one name
			'xn--iek-1lab.com',
			'*.xn--iek-1lab.com',
			'xn--e1afmkfd.xn--p1ai',
			'a.xn--p1ai'
		]);
		const view = siteView(createSite(input, db));
		expect(view.readable).toEqual(['çiçek.com', '*.çiçek.com', 'пример.рф', 'a.рф']);
		for (const bad of ['a b.com', 'ex_ample.com', '-a.com', 'a.c', 'a.xn--'])
			expect(siteInput.safeParse({ name: 'x', domains: bad, kind: 'static' }).success, bad).toBe(
				false
			);
	});

	// regression: a PHP app believed the forwarded address of whoever asked its port
	it('names the visitor to a PHP app in a header only the two of them know', () => {
		const db = testDb();
		const row = createSite(
			siteInput.parse({ name: 'Old', domains: 'old.test', kind: 'proxy', upstream: '10.0.0.5:80' }),
			db
		);
		const apps = [
			{ id: 'blog', port: 4100, php: '{}' },
			{ id: 'news', port: 4200, php: '{}' },
			{ id: 'shop', port: 4300, php: null }
		];
		const front = (o: Partial<typeof row>) => toCaddySites([{ ...row, ...o }], apps)[0].front;
		const blog = front({ kind: 'app', appId: 'blog' });
		expect(blog).toMatch(/^X-Atc-[0-9a-f]{32}$/);
		// its address typed by hand leads to the same app
		expect(front({ upstream: '127.0.0.1:4100' })).toBe(blog);
		expect(front({ kind: 'app', appId: 'news' })).not.toBe(blog);
		expect(front({ kind: 'app', appId: 'shop' })).toBeUndefined();
		// the word is for this server's app alone
		expect(front({ upstream: '10.0.0.5:4100' })).toBeUndefined();
		const rules = JSON.stringify({ paths: [{ path: '/p', to: 'app:blog', strip: false }] });
		const site = toCaddySites([{ ...row, rules }], apps)[0];
		expect(site.paths?.[0].front).toBe(blog);
		const sent = JSON.stringify(
			generateCaddyConfig({ domain: null, port: 3900, tls: false }, [site])
		);
		expect(sent).toContain(`"${blog}":["{http.vars.client_ip}"]`);
	});

	it('gives a row that leads to the panel no upstream: it answers 503, never the panel', () => {
		const db = testDb();
		const panel = { port: 3900, domain: 'panel.test' };
		const row = createSite(
			siteInput.parse({ name: 'Old', domains: 'old.test', kind: 'proxy', upstream: '10.0.0.5:80' }),
			db
		);
		const rules = (to: string) => JSON.stringify({ paths: [{ path: '/p', to, strip: false }] });
		const built = (o: Partial<typeof row>) =>
			toCaddySites([{ ...row, ...o }], [{ id: 'shop', port: 3900 }], undefined, panel)[0];
		// as the forms wrote it before they refused it
		expect(built({ upstream: '127.0.0.1:3900' })).toMatchObject({ id: 'old', kind: 'proxy' });
		expect(built({ upstream: '127.0.0.1:3900' }).upstream).toBeUndefined();
		expect(built({ upstream: 'panel.test:3900' }).upstream).toBeUndefined();
		// a container on the server's own network that took the port
		const moved = built({
			kind: 'container',
			container: 'web',
			containerPort: 3900,
			upstream: '127.0.0.1:3900'
		});
		expect(moved.upstream).toBeUndefined();
		// an app that was given the port
		expect(built({ kind: 'app', appId: 'shop', upstream: null }).upstream).toBeUndefined();
		// a path of an otherwise fine site
		const path = built({ rules: rules('localhost:3900') });
		expect(path.upstream).toBe('10.0.0.5:80');
		expect(path.paths).toEqual([{ path: '/p', strip: false }]);
		expect(built({ rules: rules('app:shop') }).paths).toEqual([{ path: '/p', strip: false }]);
		expect(built({ rules: rules('10.0.0.6:3900') }).paths).toEqual([
			{ path: '/p', strip: false, upstream: '10.0.0.6:3900' }
		]);
		// what Caddy is told: the site is there and answers 503
		const json = JSON.stringify(
			generateCaddyConfig({ ...panel, tls: false }, [built({ upstream: '127.0.0.1:3900' })])
		);
		expect(json).toContain('"site-old"');
		expect(json).toContain('"status_code":503');
		expect(json.match(/127\.0\.0\.1:3900/g)).toHaveLength(1);
	});

	// regression: unreadable rules were "no rules", and the site opened to everybody
	it('keeps a site closed while its rules cannot be read, says so, and opens it when they can', () => {
		const db = testDb();
		const input = (name: string, domain: string) =>
			siteInput.parse({ name, domains: domain, kind: 'proxy', upstream: '10.0.0.5:80' });
		createSite(input('Shop', 'shop.test'), db);
		createSite(input('Blog', 'blog.test'), db);
		const damaged = JSON.stringify({ auth: { user: 'bob', hash: 'x' }, allow: 'everyone' });
		db.update(site).set({ rules: damaged }).where(eq(site.id, 'shop')).run();
		expect(unreadableRules(db)).toEqual(['shop']);
		expect(siteView(getSite('shop', db)!).closed).toBe(true);
		expect(siteView(getSite('blog', db)!).closed).toBe(false);
		const built = toCaddySites(listSites(db), []);
		expect(built.find((s) => s.id === 'shop')).toMatchObject({ closed: true });
		expect(built.find((s) => s.id === 'shop')?.rules).toBeUndefined();
		expect(built.find((s) => s.id === 'blog')?.closed).toBeUndefined();
		const config = JSON.stringify(buildCaddyConfig(db));
		/** What Caddy is told of one site: from its id to the next one. */
		const route = (id: string) => {
			const from = config.indexOf(`"@id":"site-${id}"`);
			const next = config.indexOf('"@id"', from + 1);
			expect(from).toBeGreaterThan(0);
			return config.slice(from, next < 0 ? undefined : next);
		};
		expect(route('shop')).toContain('"status_code":503');
		expect(route('shop')).not.toMatch(/reverse_proxy|10\.0\.0\.5/);
		expect(route('blog')).toContain('reverse_proxy');
		expect(route('blog')).not.toContain('"status_code":503');

		// an alert for as long as it is so
		tellUnreadableRules(db);
		tellUnreadableRules(db);
		expect(openAlertCount(db)).toBe(1);
		db.update(site).set({ rules: null }).where(eq(site.id, 'shop')).run();
		tellUnreadableRules(db);
		expect(openAlertCount(db)).toBe(0);
		expect(siteView(getSite('shop', db)!).closed).toBe(false);
	});

	it('derives the panel route from ORIGIN', () => {
		expect(panelSite('https://panel.example.com', 3900)).toEqual({
			domain: 'panel.example.com',
			port: 3900,
			tls: true
		});
		// without a domain the address it is opened at: over HTTPS its certificate is made for it
		expect(panelSite('http://10.0.0.5', 3900)).toEqual({
			domain: null,
			port: 3900,
			tls: false,
			address: '10.0.0.5'
		});
		expect(panelSite('https://203.0.113.7', 3900)).toEqual({
			domain: null,
			port: 3900,
			tls: true,
			address: '203.0.113.7'
		});
		expect(panelSite('https://[2001:db8::7]', 3900)).toMatchObject({
			domain: null,
			tls: true,
			address: '2001:db8::7'
		});
		expect(panelSite('http://localhost:3900', 3900)).toEqual({
			domain: null,
			port: 3900,
			tls: false
		});
		expect(panelSite(undefined, 3900)).toEqual({ domain: null, port: 3900, tls: false });
	});
	// the REST API read every site to send one page of them
	it('reads one page of sites from the database, with the count of all', () => {
		const db = testDb();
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
		const db = testDb();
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
		const db = testDb();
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
		const db = testDb();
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

	// regression: all sites are one config, and one message to the agent holds 1 MiB
	it('hands a large config over in pieces that are the config again together', async () => {
		const sent: { op: string; params: Record<string, unknown> }[] = [];
		const a = {
			call: ((op: string, params: Record<string, unknown>) => {
				sent.push({ op, params });
				return Promise.resolve({ ok: true, bytes: 0 });
			}) as never
		};
		expect(await handOver({ small: true }, a)).toEqual({ config: { small: true } });
		expect(sent).toEqual([]);
		const big = { text: 'ş'.repeat(CADDY_PIECE * 2 + 10) };
		const how = (await handOver(big, a)) as { staged: string };
		expect(how.staged).toMatch(/^[a-f0-9]{16}$/);
		expect(sent.map((s) => s.params.seq)).toEqual([0, 1, 2]);
		expect(JSON.parse(sent.map((s) => s.params.text as string).join(''))).toEqual(big);
		// every piece fits a message, counted in bytes
		for (const s of sent)
			expect(Buffer.byteLength(JSON.stringify(s.params))).toBeLessThan(1024 * 1024);
	});

	// regression: one site Caddy no longer took failed every save of every site
	it('closes a site Caddy refuses as it once took it, and names a site whose change is refused', async () => {
		resetRefusedSites();
		const db = testDb();
		createSite(siteInput.parse({ name: 'Good', domains: 'good.test', kind: 'static' }), db);
		createSite(siteInput.parse({ name: 'Old', domains: 'old.test', kind: 'static' }), db);
		const panel = { domain: null, port: 3900, tls: false };
		let refuses: string | null = null;
		const loaded: string[] = [];
		const a = {
			call: ((op: string, params: { config?: unknown }) => {
				const json = JSON.stringify(params.config ?? {});
				const bad =
					refuses !== null &&
					new RegExp(
						`"@id":"site-${refuses}","match":[^}]*}\\],"handle":\\[\\{"handler":"(?!static_response)`
					).test(json);
				if (op === 'caddy.config.load') {
					if (bad)
						return Promise.reject(
							new AgentError('bad_request', 'caddy rejected the config: unknown field')
						);
					loaded.push(json);
					return Promise.resolve({ ok: true, warnings: [] });
				}
				if (op === 'caddy.config.check')
					return Promise.resolve(bad ? { ok: false, error: 'unknown field' } : { ok: true });
				return Promise.resolve({ ok: true, removed: 0 });
			}) as never
		};
		// everything is taken: remembered as accepted
		const taken = await loadSites(db, panel, [], a);
		expect(closedIn(taken.cfg)).toBe(0);
		// Caddy was updated and no longer takes the site "old" as it is
		refuses = 'old';
		const r = await loadSites(db, panel, [], a);
		expect(closedIn(r.cfg)).toBe(1);
		const routes = (
			r.cfg as { apps: { http: { servers: { atc: { routes: Record<string, unknown>[] } } } } }
		).apps.http.servers.atc.routes;
		expect(routes.find((x) => x['@id'] === 'site-old')).toMatchObject({
			handle: [{ handler: 'static_response', status_code: 503 }]
		});
		expect(JSON.stringify(routes.find((x) => x['@id'] === 'site-good'))).toContain('file_server');
		tellUnreadableRules(db);
		expect(openAlertCount(db)).toBe(1);
		// known by now: the next save of another site loads at once, without looking again
		const before = loaded.length;
		await loadSites(db, panel, [], a);
		expect(loaded.length).toBe(before + 1);
		// a site that is refused after a change is the change: the error names it, nothing is closed
		createSite(siteInput.parse({ name: 'Fresh', domains: 'fresh.test', kind: 'static' }), db);
		refuses = 'fresh';
		resetRefusedSites();
		await expect(loadSites(db, panel, [], a)).rejects.toThrow('site "fresh": unknown field');
		refuses = null;
		expect(closedIn((await loadSites(db, panel, [], a)).cfg)).toBe(0);
	});

	// regression: a reason all sites share (the certificate files, the panel's own part) made
	// each of them look refused; they stayed closed after it was gone
	it('closes no site for a reason that is not the site’s', async () => {
		resetRefusedSites();
		const db = testDb();
		for (const name of ['One', 'Two'])
			createSite(siteInput.parse({ name, domains: `${name}.test`, kind: 'static' }), db);
		const panel = { domain: null, port: 3900, tls: false };
		let bad = false;
		// takes a config with no site in it, and still refuses every load
		let alone = false;
		const refusal = new AgentError('bad_request', 'caddy rejected the config: tls');
		const a = {
			call: ((op: string, params: unknown) => {
				if (op === 'caddy.config.load')
					return bad ? Promise.reject(refusal) : Promise.resolve({ ok: true, warnings: [] });
				if (op !== 'caddy.config.check') return Promise.resolve({ ok: true, removed: 0 });
				const site = JSON.stringify(params).includes('"@id":"site-');
				return Promise.resolve(
					bad && (site || !alone) ? { ok: false, error: 'tls' } : { ok: true }
				);
			}) as never
		};
		await loadSites(db, panel, [], a);
		for (alone of [false, true]) {
			bad = true;
			await expect(loadSites(db, panel, [], a)).rejects.toThrow('tls');
			bad = false;
			const { cfg } = await loadSites(db, panel, [], a);
			expect(JSON.stringify(cfg)).not.toContain('"status_code":503');
		}
	});

	// regression: only the record came back, and a site for the VPN alone was open to everybody
	it('brings a deleted site back together with its VPN rule', () => {
		const db = testDb();
		createSite(siteInput.parse({ name: 'In', domains: 'in.test', kind: 'static' }), db);
		saveRule('site', 'in', null, db);
		const rule = getRule('site', 'in', db);
		expect(rule).toBeDefined();
		const back = deleteSite('in', db);
		expect(getRule('site', 'in', db)).toBeUndefined();
		expect(back()).toBe(true);
		expect(getRule('site', 'in', db)).toEqual(rule);
	});

	// regression: after five tries in two minutes the load was given up and nobody was told
	it('goes on trying the load at start, with one alert open until it succeeds', async () => {
		const db = testDb();
		let calls = 0;
		let openThen = -1;
		const apply = () => {
			if (++calls < 6) return Promise.reject(new Error('caddy admin: ENOENT'));
			openThen = openAlertCount(db);
			return Promise.resolve([]);
		};
		const late = keepCaddyLoaded({ apply, waits: [1, 1], maxMs: 2, db });
		expect(await late).toBe(true);
		expect(calls).toBe(6);
		// told once while it could not be loaded
		expect(openThen).toBe(1);
		// ended by the load that got through
		expect(openAlertCount(db)).toBe(0);
		// a Caddy that answers in the first round: nothing is said
		calls = 5;
		expect(await keepCaddyLoaded({ apply, waits: [1], db })).toBe(true);
		expect(openAlertCount(db)).toBe(0);
		// tests bound the rounds
		expect(
			await keepCaddyLoaded({
				apply: () => Promise.reject(new Error('down')),
				waits: [1],
				maxMs: 1,
				rounds: 2,
				db
			})
		).toBe(false);
	});

	it('loads a change Caddy did not take until it does, once for all that failed', async () => {
		let calls = 0;
		const apply = () => (++calls < 3 ? Promise.reject(new Error('away')) : Promise.resolve([]));
		for (let i = 0; i < 3; i++) caddyLater(new Error('away'), apply, [1, 1, 1, 1]);
		await vi.waitFor(() => expect(calls).toBe(3));
		await new Promise((r) => setTimeout(r, 20));
		expect(calls).toBe(3);
		// the next failure is followed up again
		caddyLater(new Error('away'), apply, [1]);
		await vi.waitFor(() => expect(calls).toBe(4));
	});

	it('loads the records of before after a failure that is no refusal', async () => {
		vi.useFakeTimers();
		try {
			const apply = vi.fn(() => Promise.resolve([]));
			caddyAfterUndo(new AgentError('bad_request', 'caddy rejected the config: tls'), apply);
			await vi.advanceTimersByTimeAsync(120_000);
			expect(apply).not.toHaveBeenCalled();
			caddyAfterUndo(new AgentError('timeout', 'no answer'), apply);
			await vi.advanceTimersByTimeAsync(120_000);
			expect(apply).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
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

	// regression: a rollback after Caddy refused undid a change saved meanwhile
	it('puts a site back only while it is still what the failed action wrote', () => {
		const db = testDb();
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
		const back = deleteSite(before.id, db);
		expect(back()).toBe(true);
		expect(back()).toBe(false);
		expect(getSite(before.id, db)?.name).toBe('Shop');
	});

	// regression: a failed first certificate turned HTTPS off for domains set meanwhile
	it('turns HTTPS off after a failed certificate only for the domains it was asked for', () => {
		const db = testDb();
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

	// regression: every server believed what a request from an address of
	// Cloudflare said about the visitor, behind Cloudflare or not
	it('tells Caddy of no trusted proxy on a server nobody set one for', () => {
		const db = testDb();
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		const plain = JSON.stringify(buildCaddyConfig(db));
		expect(plain).not.toContain('trusted_proxies');
		expect(plain).not.toContain('tls_connection_policies');
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		expect(JSON.stringify(buildCaddyConfig(db))).toContain('"trusted_proxies"');
	});

	it('names what the server answers under: the panel, its twin and the sites that are on', () => {
		const db = testDb();
		createSite(
			siteInput.parse({ name: 'Blog', domains: 'blog.test www.blog.test', kind: 'static' }),
			db
		);
		const off = createSite(
			siteInput.parse({ name: 'Off', domains: 'off.test', kind: 'static' }),
			db
		);
		setSiteEnabled(off.id, false, db);
		expect(servedNames(db, { domain: null, port: 3900, tls: false })).toEqual([
			'blog.test',
			'www.blog.test'
		]);
		expect(servedNames(db, { domain: 'panel.test', port: 3900, tls: true })).toEqual([
			'panel.test',
			'blog.test',
			'www.blog.test'
		]);
	});
});
