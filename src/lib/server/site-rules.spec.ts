import { describe, expect, it } from 'vitest';
import argon2 from 'argon2';
import { EMPTY_RULES, generateCaddyConfig, maintenancePage, siteSchema } from './caddy/config.js';
import {
	canonicalMissing,
	hashSitePassword,
	parseAllow,
	parseHeaders,
	parsePaths,
	parseRedirects,
	rulesView,
	siteRules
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
		expect(parseRedirects('old /b')).toMatchObject({ problem: 'path' });
		expect(parseRedirects('/a*b /b')).toMatchObject({ problem: 'path' });
		expect(parseRedirects('/a /b 307')).toMatchObject({ problem: 'status' });
		expect(parseRedirects('/a')).toMatchObject({ problem: 'format' });
		expect(parseRedirects('/a /b\n/c /d', 1)).toMatchObject({ line: 2, problem: 'too_many' });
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
	});

	it('needs both names for a www redirect', () => {
		expect(canonicalMissing(['example.com'], 'www')).toBe(true);
		expect(canonicalMissing(['example.com', 'www.example.com'], 'www')).toBe(false);
		expect(canonicalMissing(['example.com', 'www.example.com'], 'apex')).toBe(false);
		expect(canonicalMissing(['example.com'], 'none')).toBe(false);
	});

	it('hashes the password so Caddy can check it, and never shows the hash', async () => {
		const hash = await hashSitePassword('correct horse');
		expect(hash).toMatch(/^\$argon2id\$/);
		expect(await argon2.verify(hash, 'correct horse')).toBe(true);
		const row = { rules: JSON.stringify({ ...EMPTY_RULES, auth: { user: 'bob', hash } }) };
		expect(siteRules(row).auth?.user).toBe('bob');
		expect(JSON.stringify(rulesView(row))).not.toContain('argon2');
		expect(rulesView({ rules: '{broken' }).authUser).toBeNull();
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
	const make = (rules: Partial<typeof EMPTY_RULES>) =>
		siteSchema.parse({
			id: 'shop',
			domains: ['example.com', 'www.example.com'],
			kind: 'static',
			root: '/srv/sites/shop/current',
			rules: { ...EMPTY_RULES, ...rules }
		});

	it('keeps a site without rules as it was', () => {
		const route = byId(routesOf(generateCaddyConfig(panel, [make({})])), 'site-shop');
		expect(route.handle.map((h) => h.handler)).toEqual(['encode', 'file_server']);
	});

	it('redirects the bare name to www, keeping the path', () => {
		const routes = routesOf(generateCaddyConfig(panel, [make({ canonical: 'www' })]));
		expect(routes[0]).toMatchObject({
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
			'site-shop-https',
			'site-shop'
		]);
	});

	// regression (user request, 2026-12-21): one server listens on both ports, so Caddy added no
	// redirect of its own and an https site answered plain HTTP as well
	it('sends plain HTTP to HTTPS unless the site says no or has no certificate', () => {
		const routes = routesOf(generateCaddyConfig(panel, [make({})]));
		expect(byId(routes, 'site-shop-https')).toEqual({
			'@id': 'site-shop-https',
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
		// review: the header alone kept the redirect away, from anyone who sent it; now only from a
		// trusted proxy that took HTTPS in front of this server
		const behind = routesOf(
			generateCaddyConfig(panel, [make({})], [], { trusted: ['173.245.48.0/20'] })
		);
		expect(byId(behind, 'site-shop-https')?.match).toEqual([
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
		expect(routes.map((r) => r['@id'])).toEqual(['panel-twin', 'panel-https', 'panel']);
		expect(byId(routes, 'panel-twin').handle[0]).toMatchObject({
			status_code: 301,
			headers: { Location: ['https://example.com{http.request.uri}'] }
		});
		const off = routesOf(
			generateCaddyConfig({ domain: 'example.com', port: 3900, tls: true, https: false }, [])
		);
		expect(off.map((r) => r['@id'])).toEqual(['panel']);
	});

	it('puts headers, the allowlist, maintenance, redirects and the password before the site', () => {
		const route = byId(
			routesOf(
				generateCaddyConfig(panel, [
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
			'authentication',
			'encode'
		]);
		expect(sub.routes[1].match).toEqual([{ not: [{ client_ip: { ranges: ['10.0.0.0/8'] } }] }]);
		expect(sub.routes[2].handle[0]).toMatchObject({ status_code: 503 });
		expect(sub.routes[3]).toMatchObject({ match: [{ path: ['/old'] }] });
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
		expect(why('/a 127.0.0.1:1\n/a/ 127.0.0.1:2')).toBe('2 duplicate');
	});
});
