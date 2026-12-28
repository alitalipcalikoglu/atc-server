import { describe, expect, it } from 'vitest';
import argon2 from 'argon2';
import { EMPTY_RULES, siteSchema } from '#lib/server/caddy/site-schema.js';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';
import { maintenancePage } from '#lib/server/caddy/pages.js';
import { hashSitePassword } from './site-password.js';
import { readSiteRule } from '../../../../server/site-rule.mjs';
import { standalone } from '../../../../install/caddy-standalone.mjs';
import {
	canonicalMissing,
	parseAllow,
	parseCache,
	parseHeaders,
	parseLimits,
	parseOpen,
	parsePaths,
	parseRedirects,
	parseSkip,
	rulesView,
	readSiteRules
} from './site-rules.js';

type Route = { '@id'?: string; match?: unknown; handle: Record<string, unknown>[] };
const routesOf = (c: Record<string, unknown>): Route[] =>
	(c as { apps: { http: { servers: { atc: { routes: Route[] } } } } }).apps.http.servers.atc.routes;

describe('site rule parsers', () => {
	it('reads redirects and names the wrong line', () => {
		expect(parseRedirects('# moved\n/old /new\n/blog/* https://blog.example.com 302\n')).toEqual({
			ok: true,
			value: [
				{ from: '/old', to: '/new', status: 301 },
				{ from: '/blog/*', to: 'https://blog.example.com', status: 302 }
			]
		});
		expect(parseRedirects('/a /b\n/x {env.APP_KEY}')).toEqual({
			ok: false,
			line: 2,
			problem: 'target'
		});
		// a star in the target is what the star of the path stood for, behind a folder: right after a
		// name it could make another name of it
		for (const [line, ok] of [
			['/old/* /new/*', true],
			['/* https://new.example.com/*', true],
			['/old /new/*', false],
			['/old/* https://new.example.com*', false],
			['/old/* /a*b', false],
			['/old/* https://*', false]
		] as const)
			expect(parseRedirects(line).ok, line).toBe(ok);
		expect(parseRedirects('old /b')).toMatchObject({ problem: 'path' });
		expect(parseRedirects('/a*b /b')).toMatchObject({ problem: 'path' });
		expect(parseRedirects('/a /b 307')).toMatchObject({ problem: 'status' });
		expect(parseRedirects('/a')).toMatchObject({ problem: 'format' });
		expect(parseRedirects('/a /b\n/c /d', 1)).toMatchObject({ line: 2, problem: 'too_many' });
	});

	it('reads cache rules and writes them back as they were', () => {
		const text = '/assets/* 1y\n*.css *.js 7d\n/api/* off\n/feed.xml 90s\n* 0';
		const read = parseCache(`# kept\n${text}\n`);
		expect(read).toEqual({
			ok: true,
			value: [
				{ match: ['/assets/*'], seconds: 31_536_000 },
				{ match: ['*.css', '*.js'], seconds: 604_800 },
				{ match: ['/api/*'], seconds: -1 },
				{ match: ['/feed.xml'], seconds: 90 },
				{ match: ['*'], seconds: 0 }
			]
		});
		if (read.ok)
			expect(rulesView({ rules: JSON.stringify({ cache: read.value }) }).cache).toBe(text);
		for (const bad of ['assets/* 1y', '/a*b 1d', '/x{env.APP_KEY} 1d', '/a?b 1d', '**.js 1d'])
			expect(parseCache(bad)).toMatchObject({ ok: false, problem: 'cache_path' });
		for (const bad of ['/a 2y', '/a 366d', '/a 7', '/a -1d', '/a /b'])
			expect(parseCache(bad)).toMatchObject({ ok: false, problem: 'duration' });
		expect(parseCache('7d')).toMatchObject({ problem: 'format' });
		expect(parseCache('*.js 1d\n/a *.js 2d')).toMatchObject({ line: 2, problem: 'duplicate' });
		expect(parseCache('/a 1d\n/b 1d', 1)).toMatchObject({ line: 2, problem: 'too_many' });
	});

	it('reads request limits and writes them back as they were', () => {
		const text = '/login 10/1m\n/login 60/1h\n*.php 5/10s\n* 600/1m';
		const read = parseLimits(text);
		expect(read).toMatchObject({
			ok: true,
			value: [{ path: '/login', events: 10, seconds: 60 }, {}, {}, {}]
		});
		if (read.ok)
			expect(rulesView({ rules: JSON.stringify({ limits: read.value }) }).limits).toBe(text);
		for (const bad of [
			'/a 0/1m',
			'/a 1001/1m',
			'/a 10/2h',
			'/a 10/off',
			'/a 10',
			'/a 10/0',
			'/a 1/1m/1'
		])
			expect(parseLimits(bad)).toMatchObject({ ok: false, problem: 'limit' });
		expect(parseLimits('login 10/1m')).toMatchObject({ problem: 'cache_path' });
		expect(parseLimits('/a 10 / 1m')).toMatchObject({ problem: 'format' });
		expect(parseLimits('/a 1/1m\n/a 2/60s')).toMatchObject({ line: 2, problem: 'duplicate' });
	});

	it('takes only the numbers of rules that look for an attack', () => {
		expect(parseSkip('942100, 941160\n942100')).toEqual({ ok: true, value: [942100, 941160] });
		// 901 prepares, 949 decides, 980 counts: without them nothing would be refused any more
		for (const bad of ['901100', '949110', '980170', '1000001', '942', '942100"'])
			expect(parseSkip(bad)).toMatchObject({ ok: false, problem: 'rule' });
	});

	it('leaves only paths out of the firewall, never an ending or the whole site', () => {
		expect(parseOpen('/wp-admin/*\n/wp-json/*\n/wp-admin/*\n/save')).toEqual({
			ok: true,
			value: ['/wp-admin/*', '/wp-json/*', '/save']
		});
		// `/index.php/x.png` is answered by the page: an ending would let every attack through
		for (const bad of ['*', '/', '/*', '//*', '*.png', '/a*b', '/a b', 'wp-admin', '/{x}'])
			expect(parseOpen(bad), bad).toMatchObject({ ok: false, problem: 'open_path' });
	});

	it('reads addresses and networks', () => {
		expect(parseAllow('203.0.113.7\n10.0.0.0/8\n2001:DB8::/32')).toEqual({
			ok: true,
			value: ['203.0.113.7', '10.0.0.0/8', '2001:db8::/32']
		});
		for (const bad of ['10.0.0.0/33', 'example.com', '1.2.3.4/8/9', '::/129', '1.2.3'])
			expect(parseAllow(bad)).toMatchObject({ ok: false, problem: 'address' });
	});

	it('reads headers and refuses placeholders and owned headers', () => {
		expect(parseHeaders('X-Frame-Options: DENY\nPermissions-Policy: camera=()')).toEqual({
			ok: true,
			value: [
				{ name: 'X-Frame-Options', value: 'DENY' },
				{ name: 'Permissions-Policy', value: 'camera=()' }
			]
		});
		expect(parseHeaders('X-Leak: {env.APP_KEY}')).toMatchObject({ problem: 'header_value' });
		expect(parseHeaders('Content-Length: 1')).toMatchObject({ problem: 'header_reserved' });
		expect(parseHeaders('Bad Name: x')).toMatchObject({ problem: 'header_name' });
		expect(parseHeaders('no colon')).toMatchObject({ problem: 'format' });
		// regression: a name on two lines: both values where a header takes several, the
		// second line named where it takes one
		expect(parseHeaders('Link: <a>\nlink: <b>')).toMatchObject({ ok: true });
		expect(parseHeaders('X-Frame-Options: DENY\nx-frame-options: SAMEORIGIN')).toEqual({
			ok: false,
			line: 2,
			problem: 'header_twice'
		});
	});

	it('needs both names for a www redirect', () => {
		expect(canonicalMissing(['example.com'], 'www')).toBe(true);
		expect(canonicalMissing(['example.com', 'www.example.com'], 'www')).toBe(false);
		expect(canonicalMissing(['example.com', 'www.example.com'], 'apex')).toBe(false);
		expect(canonicalMissing(['example.com'], 'none')).toBe(false);
	});

	it('hashes the password, and never shows the hash', async () => {
		const hash = await hashSitePassword('correct horse');
		expect(hash).toMatch(/^\$argon2id\$/);
		expect(await argon2.verify(hash, 'correct horse')).toBe(true);
		const row = { rules: JSON.stringify({ ...EMPTY_RULES, auth: { user: 'bob', hash } }) };
		expect(readSiteRules(row)?.auth?.user).toBe('bob');
		expect(JSON.stringify(rulesView(row))).not.toContain('argon2');
		expect(rulesView(row)).toMatchObject({ unreadable: false, authUser: 'bob' });
	});

	// regression: rules that could not be read counted as "no rules": the password and the
	// address list of a site were gone without a word, and the next save wrote over what was there
	it('reads rules that cannot be read as that, never as no rules', () => {
		expect(readSiteRules({ rules: null })).toEqual(EMPTY_RULES);
		const hash = '$argon2id$v=19$x';
		for (const rules of [
			'{broken',
			'[]',
			'"text"',
			// a password and an address list, with one field that is not what the schema knows
			JSON.stringify({
				...EMPTY_RULES,
				auth: { user: 'bob', hash },
				allow: ['10.0.0.0/8'],
				https: 'yes'
			}),
			JSON.stringify({ ...EMPTY_RULES, auth: { user: 'bob', hash }, redirects: [{ from: '/a' }] })
		]) {
			expect(readSiteRules({ rules }), rules).toBeNull();
			expect(rulesView({ rules })).toMatchObject({ unreadable: true, authUser: null });
		}
	});
});

/** The ids of the site's routes, without the panel's catch-all at the end. */
const siteIds = (routes: Route[]) =>
	routes.map((r) => r['@id']).filter((id) => id?.startsWith('site-'));

const byId = (routes: Route[], id: string): Route => {
	const found = routes.find((r) => r['@id'] === id);
	if (!found) throw new Error(`no route ${id}`);
	return found;
};

describe('site rules in the Caddy config', () => {
	const panel = { domain: null, port: 3900, tls: false };
	const withKey = { ...panel, proxyToken: 'proxy-token', passwordKey: 'key-of-the-panel' };
	const make = (rules: Partial<typeof EMPTY_RULES>) =>
		siteSchema.parse({
			id: 'shop',
			domains: ['example.com', 'www.example.com'],
			kind: 'static',
			root: '/srv/sites/shop/current',
			rules: { ...EMPTY_RULES, ...rules }
		});

	it('closes a site whose rules cannot be read: nothing of it is served', () => {
		const closed = siteSchema.parse({
			id: 'shop',
			domains: ['example.com'],
			kind: 'static',
			root: '/srv/sites/shop/current',
			closed: true
		});
		const route = byId(routesOf(generateCaddyConfig(panel, [closed])), 'site-shop');
		expect(route.match).toEqual([{ host: ['example.com'] }]);
		expect(route.handle).toEqual([
			{ handler: 'static_response', status_code: 503, headers: { 'Retry-After': ['10'] } }
		]);
		expect(JSON.stringify(route)).not.toMatch(/file_server|reverse_proxy|authentication/);
	});

	it('keeps a site without rules as it was', () => {
		const route = byId(routesOf(generateCaddyConfig(panel, [make({})])), 'site-shop');
		// nothing in front of the site but its own rule for hidden files
		expect(route.handle.map((h) => h.handler)).toEqual(['subroute', 'encode', 'subroute']);
	});

	it('redirects the bare name to www, keeping the path', () => {
		const routes = routesOf(generateCaddyConfig(panel, [make({ canonical: 'www' })]));
		expect(routes[1]).toMatchObject({
			match: [{ host: ['example.com'] }],
			handle: [
				{
					handler: 'static_response',
					status_code: 301,
					headers: { Location: ['https://www.example.com{http.request.uri}'] }
				}
			]
		});
		expect(siteIds(routes)).toEqual([
			'site-shop-canonical-example.com',
			'site-shop:https',
			'site-shop'
		]);
	});

	// regression: one server listens on both ports, so Caddy added no
	// redirect of its own and an https site answered plain HTTP as well
	it('sends plain HTTP to HTTPS unless the site says no or has no certificate', () => {
		const routes = routesOf(generateCaddyConfig(panel, [make({})]));
		expect(byId(routes, 'site-shop:https')).toEqual({
			'@id': 'site-shop:https',
			match: [
				{
					host: ['example.com', 'www.example.com'],
					protocol: 'http'
				}
			],
			handle: [
				{
					handler: 'static_response',
					status_code: 308,
					headers: { Location: ['https://{http.request.host}{http.request.uri}'] }
				}
			],
			terminal: true
		});
		// regression: the header alone kept the redirect away, from anyone who sent it; now only from a
		// trusted proxy that took HTTPS in front of this server
		const behind = routesOf(
			generateCaddyConfig(panel, [make({})], [], { trusted: ['173.245.48.0/20'] })
		);
		expect(byId(behind, 'site-shop:https')?.match).toEqual([
			{
				host: ['example.com', 'www.example.com'],
				protocol: 'http',
				not: [
					{
						header: { 'X-Forwarded-Proto': ['https'] },
						remote_ip: { ranges: ['173.245.48.0/20'] }
					}
				]
			}
		]);
		const off = routesOf(generateCaddyConfig(panel, [make({ https: false })]));
		expect(siteIds(off)).toEqual(['site-shop']);
		const plain = siteSchema.parse({ ...make({}), tls: 'none' });
		expect(siteIds(routesOf(generateCaddyConfig(panel, [plain])))).toEqual(['site-shop']);
	});

	it('sends the panel twin on to the panel and its plain HTTP to HTTPS', () => {
		const routes = routesOf(
			generateCaddyConfig(
				{ domain: 'example.com', port: 3900, tls: true, twin: 'www.example.com', https: true },
				[]
			)
		);
		expect(routes.map((r) => r['@id'])).toEqual(['panel-twin', 'panel-https', 'panel', 'no-site']);
		expect(byId(routes, 'panel-twin').handle[0]).toMatchObject({
			status_code: 301,
			headers: { Location: ['https://example.com{http.request.uri}'] }
		});
		const off = routesOf(
			generateCaddyConfig({ domain: 'example.com', port: 3900, tls: true, https: false }, [])
		);
		expect(off.map((r) => r['@id'])).toEqual(['panel', 'no-site']);
	});

	it('puts headers, the allowlist, maintenance, redirects and the password before the site', () => {
		const route = byId(
			routesOf(
				generateCaddyConfig(withKey, [
					make({
						headers: [{ name: 'X-Frame-Options', value: 'DENY' }],
						allow: ['10.0.0.0/8'],
						maintenance: { on: true, message: 'Back at <b>5</b> {env.APP_KEY}' },
						redirects: [{ from: '/old', to: '/new', status: 302 }],
						auth: { user: 'bob', hash: '$argon2id$v=19$x' }
					})
				])
			),
			'site-shop'
		);
		const sub = route.handle[0] as { handler: string; routes: Route[] };
		expect(sub.handler).toBe('subroute');
		expect(sub.routes.map((r) => r.handle[0].handler)).toEqual([
			'headers',
			'static_response',
			'static_response',
			'static_response',
			// the password: Caddy asks the panel
			'reverse_proxy',
			// the site itself: its hidden files first (they are not served), then the files
			'subroute'
		]);
		expect(sub.routes.at(-1)?.handle.map((h) => h.handler)).toEqual([
			'subroute',
			'encode',
			'subroute'
		]);
		expect(sub.routes[1].match).toEqual([{ not: [{ client_ip: { ranges: ['10.0.0.0/8'] } }] }]);
		expect(sub.routes[2].handle[0]).toMatchObject({ status_code: 503 });
		expect(sub.routes[3]).toMatchObject({ match: [{ path: ['/old'] }] });
	});

	// regression: the star of the target was sent as it stands
	it('carries what the star stood for to the new address, and to no other server', () => {
		const redirects = [{ from: '/old.v1/*', to: '/new/*', status: 301 as const }];
		const route = byId(routesOf(generateCaddyConfig(panel, [make({ redirects })])), 'site-shop');
		const moved = (route.handle[0] as { routes: Route[] }).routes[0];
		const [{ vars_regexp: found }] = moved.match as {
			vars_regexp: Record<string, { pattern: string }>;
		}[];
		const { pattern } = found['{http.request.uri}'];
		expect(moved.handle[0]).toMatchObject({
			headers: { Location: ['/new/{http.regexp.moved0.1}{http.regexp.moved0.2}'] }
		});
		const parts = (uri: string) => new RegExp(pattern.replace('(?i)', ''), 'i').exec(uri)?.slice(1);
		const rest = (uri: string) => parts(uri)?.[0];
		// regression: the query was lost, and a coded `?` or space came out bare
		expect(parts('/old.v1/x?page=2&a=/b')).toEqual(['x', '?page=2&a=/b']);
		expect(rest('/old.v1/a%3Fb%25%20c')).toBe('a%3Fb%25%20c');
		expect(rest('/%6Fld.v1/a')).toBe('a');
		expect(rest('/old.v1/%2F%5C%09%2felsewhere.example')).toBe('elsewhere.example');
		expect(rest('/old.v1/a/b.html')).toBe('a/b.html');
		expect(rest('/old.v1///elsewhere.example')).toBe('elsewhere.example');
		expect(rest('/old.v1/\\elsewhere.example')).toBe('elsewhere.example');
		for (const front of ['\t/', '\t\\', '/\t/', ' /', '\x01/'])
			expect(rest(`/old.v1/${front}elsewhere.example`), front).toBe('elsewhere.example');
		expect(rest('/oldxv1/a')).toBeUndefined();
	});

	describe('the cache rules of a site', () => {
		const cache = [
			{ match: ['/assets/*'], seconds: 31_536_000 },
			{ match: ['/api/*'], seconds: -1 },
			{ match: ['*'], seconds: 0 }
		];
		const of = (rules: object, extra: object = {}) => {
			const site = siteSchema.parse({ ...make({ cache, ...rules }), ...extra });
			const route = byId(routesOf(generateCaddyConfig(withKey, [site])), 'site-shop');
			return (route.handle[0] as { routes: (Route & { group?: string })[] }).routes.filter(
				(r) => r.group === 'cache'
			);
		};
		const sent = (routes: Route[]) =>
			routes.map(
				(r) => (r.handle[0].response as { set: Record<string, string[]> }).set['Cache-Control'][0]
			);

		it('sends the first line that fits, only with good answers that say nothing themselves', () => {
			const routes = of({});
			expect(sent(routes)).toEqual(['public, max-age=31536000, immutable', 'no-store', 'no-cache']);
			expect(routes[0].handle[0].response).toMatchObject({
				require: { status_code: [2, 304], headers: { 'Cache-Control': null, 'Set-Cookie': null } }
			});
		});

		it('keeps what is not for everybody out of shared caches', () => {
			const auth = { user: 'bob', hash: '$argon2id$v=19$x' };
			for (const routes of [
				of({ auth }),
				of({ allow: ['10.0.0.0/8'] }),
				of({}, { vpn: ['10.8.0.2'] })
			])
				expect(sent(routes)[0]).toBe('private, max-age=31536000, immutable');
		});

		// regression: an app that says nothing had a signed-in visitor's page kept for all
		it('keeps what an app answers to a visitor it may know out of shared caches', () => {
			const app = of({}, { kind: 'proxy', upstream: '127.0.0.1:4000' });
			expect(sent(app)).toEqual([
				'private, max-age=31536000, immutable',
				'public, max-age=31536000, immutable',
				'no-store',
				'no-cache'
			]);
			expect(app[0].match).toEqual([
				{ path: ['/assets/*'], header: { Cookie: ['*'] } },
				{ path: ['/assets/*'], header: { Authorization: ['*'] } }
			]);
			// a static site with a path that leads to an app
			const paths = [{ path: '/api', strip: false, upstream: '127.0.0.1:4000' }];
			expect(sent(of({}, { paths }))[0]).toContain('private');
		});

		it('never has the page of a single-page app kept in place of a file that is gone', () => {
			const [assets, , all] = of(
				{},
				{ kind: 'static', root: '/srv/sites/shop/current', spa: true }
			);
			expect(assets.match).toEqual([
				{
					path: ['/assets/*'],
					file: { root: '/srv/sites/shop/current', try_files: ['{http.request.uri.path}'] }
				}
			]);
			expect(all.match).toEqual([{ path: ['*'] }]);
		});
	});

	// regression: Caddy hashed every password it was sent itself, as many at once as came
	describe('the password of a site', () => {
		const hash = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA';
		const asking = (p: typeof panel, user = 'bob') => {
			const route = byId(
				routesOf(generateCaddyConfig(p, [make({ auth: { user, hash } })])),
				'site-shop'
			);
			const sub = route.handle[0] as { routes: Route[] };
			return sub.routes[0].handle[0] as {
				handler: string;
				upstreams: { dial: string }[];
				rewrite: { method: string; uri: string };
				headers: { request: { delete: string[]; set: Record<string, string[]> } };
				handle_response: { match: { status_code: number[] }; routes: unknown[] }[];
				load_balancing: { try_duration: string };
			};
		};

		it('is asked of the panel, with nothing of the visitor but the name and password', () => {
			const ask = asking(withKey);
			expect(ask.handler).toBe('reverse_proxy');
			expect(ask.upstreams).toEqual([{ dial: '127.0.0.1:3900' }]);
			// GET, so the body stays for the site; no query of the visitor
			expect(ask.rewrite).toEqual({ method: 'GET', uri: '/api/site-auth?' });
			// cookies of the site, and an `Upgrade` the panel would take for a terminal, stay behind
			expect(ask.headers.request.delete).toEqual(['*']);
			expect(Object.keys(ask.headers.request.set).sort()).toEqual([
				'Authorization',
				'X-Forwarded-For',
				'x-atc-proxy',
				'x-atc-site-rule'
			]);
			expect(ask.headers.request.set.Authorization).toEqual([
				'{http.request.header.Authorization}'
			]);
			expect(ask.headers.request.set['X-Forwarded-For']).toEqual(['{http.vars.client_ip}']);
			expect(ask.headers.request.set['x-atc-proxy']).toEqual(['proxy-token']);
			// only a 2xx goes on to the site; anything else is the answer the visitor gets
			expect(ask.handle_response).toEqual([{ match: { status_code: [2] }, routes: [] }]);
			// a panel that starts again is waited for
			expect(ask.load_balancing.try_duration).toBe('15s');
		});

		it('sends the rule signed, in letters that mean nothing to Caddy', () => {
			const [sent] = asking(withKey, 'böb').headers.request.set['x-atc-site-rule'];
			expect(sent).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
			expect(readSiteRule(sent, 'key-of-the-panel')).toEqual({ site: 'shop', user: 'böb', hash });
			expect(readSiteRule(sent, 'another key')).toBeNull();
			expect(readSiteRule(`${sent.slice(0, -2)}AA`, 'key-of-the-panel')).toBeNull();
			expect(readSiteRule('', 'key-of-the-panel')).toBeNull();
			expect(readSiteRule(null, 'key-of-the-panel')).toBeNull();
		});

		it('leaves no check of a password to Caddy itself', () => {
			const text = JSON.stringify(
				generateCaddyConfig(withKey, [make({ auth: { user: 'bob', hash } })])
			);
			expect(text).not.toMatch(/"authentication"|http_basic|hash_cache/);
		});

		it('is turned into a check of Caddy itself when the panel is taken off the server', () => {
			const config = generateCaddyConfig(withKey, [
				make({ allow: ['10.0.0.0/8'], auth: { user: 'böb', hash } })
			]);
			expect(standalone(config)).toEqual(['shop']);
			const sub = byId(routesOf(config), 'site-shop').handle[0] as { routes: Route[] };
			expect(sub.routes.map((r) => r.handle[0].handler)).toEqual([
				'static_response',
				'authentication',
				'subroute'
			]);
			expect(sub.routes[1].handle[0]).toEqual({
				handler: 'authentication',
				providers: {
					http_basic: {
						accounts: [{ username: 'böb', password: hash }],
						hash: { algorithm: 'argon2id' },
						hash_cache: {},
						realm: 'restricted'
					}
				}
			});
			// nothing asks the panel any more; a second run changes nothing
			expect(JSON.stringify(config)).not.toMatch(/site-auth|x-atc-site-rule/);
			expect(standalone(config)).toEqual([]);
		});

		it('closes the site when nothing can sign the rule: never open without its password', () => {
			const route = byId(
				routesOf(generateCaddyConfig(panel, [make({ auth: { user: 'bob', hash } })])),
				'site-shop'
			);
			const sub = route.handle[0] as { routes: Route[] };
			expect(sub.routes[0].handle).toEqual([
				{ handler: 'static_response', status_code: 503, headers: { 'Retry-After': ['10'] } }
			]);
		});
	});

	it('escapes the maintenance text, braces included', () => {
		const page = maintenancePage('Back at <b>5</b>\n{env.APP_KEY}');
		expect(page).toContain('<p>Back at &lt;b&gt;5&lt;/b&gt;</p><p>&#123;env.APP_KEY&#125;</p>');
		expect(page).not.toContain('{env');
		// user request: a full-screen page in Turkish and English, nothing loaded from elsewhere
		const plain = maintenancePage('');
		expect(plain).toContain('Kısa bir aradayız');
		expect(plain).toContain('scheduled maintenance');
		expect(plain).not.toMatch(/https?:\/\/|<script|<link/);
		// the only Caddy placeholder is the host name
		expect(plain.match(/\{[a-z][a-z0-9_.]*\}/g)).toEqual(['{http.request.host}']);
	});
});

describe('parsePaths', () => {
	const apps = ['blog'];
	const panel = { port: 3900, domain: 'panel.test' };
	it('reads addresses and apps; a slash at the end of the target leaves the path out', () => {
		const r = parsePaths(
			'# notes\n/api 127.0.0.1:4000/\n/admin/ app:blog\n/x/* https://lan.example.com\n/y http://h:80',
			apps
		);
		expect(r).toEqual({
			ok: true,
			value: [
				{ path: '/api', to: '127.0.0.1:4000', strip: true },
				{ path: '/admin', to: 'app:blog', strip: false },
				{ path: '/x', to: 'https://lan.example.com:443', strip: false },
				{ path: '/y', to: 'h:80', strip: false }
			]
		});
	});
	it('names the wrong line and why', () => {
		const why = (t: string) => {
			const r = parsePaths(t, apps);
			return r.ok ? null : `${r.line} ${r.problem}`;
		};
		expect(why('/api')).toBe('1 format');
		expect(why('/ 127.0.0.1:1')).toBe('1 path_prefix');
		expect(why('/a/../b 127.0.0.1:1')).toBe('1 path_prefix');
		expect(why('/a{b} 127.0.0.1:1')).toBe('1 path_prefix');
		expect(why('/a 127.0.0.1')).toBe('1 upstream');
		expect(why('/a 127.0.0.1:99999')).toBe('1 upstream');
		expect(why('/a unix//run/docker.sock')).toBe('1 upstream');
		expect(why('/a app:none')).toBe('1 app');
		// regression: the panel's own port is no path of a site
		for (const to of ['127.0.0.1:3900', 'localhost:3900/', 'http://127.1:3900', 'panel.test:3900'])
			expect(parsePaths(`/ok 10.0.0.5:80\n/a ${to}`, apps, 50, panel), to).toEqual({
				ok: false,
				line: 2,
				problem: 'panel'
			});
		expect(parsePaths('/a 127.0.0.1:3901', apps, 50, panel).ok).toBe(true);
		expect(why('/a 127.0.0.1:1\n/a/ 127.0.0.1:2')).toBe('2 duplicate');
	});
});
