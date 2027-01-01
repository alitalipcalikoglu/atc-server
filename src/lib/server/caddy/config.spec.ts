import { describe, expect, it } from 'vitest';
import {
	domainSchema,
	siteRulesSchema,
	siteSchema,
	type Site
} from '#lib/server/caddy/site-schema.js';
import { generateCaddyConfig, headerValues } from '#lib/server/caddy/config.js';

const site = (o: Partial<Site> & Pick<Site, 'id' | 'domains' | 'kind'>): Site =>
	siteSchema.parse(o);

describe('caddy config generator', () => {
	it('validates domains', () => {
		for (const ok of ['example.com', 'Sub.Example.co.uk', '*.example.org', 'xn--80ak6aa92e.com'])
			expect(domainSchema.safeParse(ok).success).toBe(true);
		for (const bad of ['localhost', 'ex ample.com', '-x.com', 'http://a.com', 'a..com'])
			expect(domainSchema.safeParse(bad).success).toBe(false);
		expect(domainSchema.parse(' Foo.COM ')).toBe('foo.com');
	});
	it('panel without a domain is a catch-all route after the sites, http only', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({ id: 'a', domains: ['a.test'], kind: 'static', root: '/srv/a', tls: 'none' })
		]);
		const server = (
			c as {
				apps: {
					http: {
						servers: {
							atc: {
								listen: string[];
								routes: { '@id': string; match?: unknown }[];
								automatic_https?: { skip: string[] };
							};
						};
					};
				};
			}
		).apps.http.servers.atc;
		expect(server.listen).toEqual([':80']);
		expect(server.routes.map((r) => r['@id'])).toEqual(['visit-notes', 'site-a', 'panel']);
		expect(server.routes[2].match).toBeUndefined();
		expect(server.automatic_https).toEqual({ skip: ['a.test'] });
	});
	it('panel with a domain and tls sites listens on 443 and keeps websockets open on reload', () => {
		const c = generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, [
			site({
				id: 'app',
				domains: ['app.test', 'www.app.test'],
				kind: 'proxy',
				upstream: '127.0.0.1:4001'
			}),
			site({ id: 'off', domains: ['off.test'], kind: 'static', root: '/srv/off', enabled: false })
		]);
		const json = JSON.stringify(c);
		expect(json).toContain('":443"');
		expect(json).toContain('"stream_close_delay":"10m"');
		expect(json).not.toContain('/srv/off');
		expect(json).toContain('"host":["panel.test"]');
		// regression: a site that is off had no route: its name showed the panel's sign-in
		// page or an empty 200. It answers 503, orders no certificate, and a name nobody has gets 404
		const routes = (
			c as { apps: { http: { servers: { atc: { routes: Record<string, unknown>[] } } } } }
		).apps.http.servers.atc.routes;
		expect(routes.find((r) => r['@id'] === 'site-off')).toMatchObject({
			match: [{ host: ['off.test'] }],
			handle: [{ handler: 'static_response', status_code: 503 }],
			terminal: true
		});
		expect(routes.at(-1)).toMatchObject({
			'@id': 'no-site',
			handle: [{ handler: 'static_response', status_code: 404 }]
		});
		expect(json).toContain('"automatic_https":{"skip":["off.test"]}');
		expect(c).toMatchObject({ admin: { listen: 'unix//run/caddy/admin.sock|0600' } });
	});
	it('a wildcard name loads the certificate the panel got and Caddy orders none for it', () => {
		const c = generateCaddyConfig(
			{ domain: null, port: 3900, tls: false },
			[
				site({ id: 'w', domains: ['*.wild.test', 'wild.test'], kind: 'static', root: '/srv/w' }),
				site({ id: 'p', domains: ['p.test'], kind: 'static', root: '/srv/p', tls: 'none' })
			],
			[{ certificate: '/etc/caddy/atc-certs/ab.crt', key: '/etc/caddy/atc-certs/ab.key' }]
		) as { apps: Record<string, { servers?: { atc: Record<string, unknown> } }> };
		expect(c.apps.http.servers!.atc.automatic_https).toEqual({
			skip: ['p.test'],
			skip_certificates: ['*.wild.test']
		});
		expect(c.apps.tls).toEqual({
			certificates: {
				load_files: [
					{ certificate: '/etc/caddy/atc-certs/ab.crt', key: '/etc/caddy/atc-certs/ab.key' }
				]
			}
		});
		// without wildcard names nothing changes
		const plain = generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, []);
		expect(JSON.stringify(plain)).not.toContain('load_files');
	});
	it('spa static sites rewrite unknown paths to index.html', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({ id: 's', domains: ['s.test'], kind: 'static', root: '/srv/s', spa: true })
		]);
		expect(JSON.stringify(c)).toContain('"try_files":["{http.request.uri.path}","/index.html"]');
	});
	// regression: only `.git` and `.env` were hidden, by the file server's own list
	it('static sites answer 404 for names with a dot in front before any file is looked at', () => {
		type Handler = { handler: string; routes?: { match?: unknown; handle: Handler[] }[] };
		const handlers = (spa: boolean): Handler[] => {
			const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
				site({ id: 's', domains: ['s.test'], kind: 'static', root: '/srv/s', spa })
			]) as {
				apps: { http: { servers: { atc: { routes: { '@id'?: string; handle: Handler[] }[] } } } };
			};
			return c.apps.http.servers.atc.routes.find((r) => r['@id'] === 'site-s')!.handle;
		};
		for (const spa of [false, true]) {
			const [first, ...rest] = handlers(spa);
			expect(first.handler).toBe('subroute');
			expect(first.routes).toEqual([
				{
					match: [
						{ path_regexp: { pattern: '^/+[^/]+/(.*/)?\\.' } },
						{
							path_regexp: { pattern: '^/+\\.' },
							not: [{ path_regexp: { pattern: '^/+\\.well-known(/|$)' } }]
						}
					],
					handle: [{ handler: 'static_response', status_code: 404 }]
				}
			]);
			// the file server after it, with no list of its own
			const text = JSON.stringify(rest);
			expect(text).toContain('"handler":"file_server","root":"/srv/s"');
			// `/about` is about.html, and what is not there gets the page the site has for that
			expect(
				text.includes('"try_files":["{http.request.uri.path}","{http.request.uri.path}.html"]')
			).toBe(!spa);
			expect(text.includes('"status_code":404')).toBe(!spa);
			expect(text).not.toContain('"hide"');
		}
		// a proxied site serves what its own server decides
		const proxied = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({ id: 'p', domains: ['p.test'], kind: 'proxy', upstream: '127.0.0.1:4001' })
		]);
		expect(JSON.stringify(proxied)).not.toContain('path_regexp');
	});
});

// regression: local processes could pose as any visitor address; Caddy now vouches
// for the forwarded address with a token, which it must send to the panel and to no hosted site
// regression: without a `default` log of its own Caddy wrote every request to the journal too
describe('where Caddy writes', () => {
	it('sends requests to the file alone and keeps the rest in the journal', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, []) as {
			logging: {
				logs: Record<
					string,
					{
						include?: string[];
						exclude?: string[];
						level?: string;
						writer?: { output: string };
						encoder?: unknown;
					}
				>;
			};
		};
		const { default: rest, access, admin } = c.logging.logs;
		expect(rest?.exclude).toContain('http.log.access');
		expect(rest?.writer).toBeUndefined();
		// regression: a request cut halfway was written with its headers, the panel's token among them
		expect(rest?.encoder).toMatchObject({
			format: 'filter',
			wrap: { format: 'json' },
			fields: {
				'request>headers': { filter: 'delete' },
				'request>uri': { filter: 'regexp', value: '' }
			}
		});
		expect(access?.include).toEqual(['http.log.access']);
		expect(access?.writer?.output).toBe('file');
		// the admin API says a line for every load of the panel: only its warnings are kept
		expect(rest?.exclude).toContain('admin.api');
		expect(admin).toMatchObject({ level: 'WARN', include: ['admin.api'] });
	});
});

// regression: Caddy sent the panel's visitors to its port, which a hosted app could take while the
// panel restarted, and their passwords went with them
describe('the socket of the panel', () => {
	// regression: only targets with a port were waited for, and every update of the panel showed
	// whoever was using it the screen "the server cannot be reached"
	it('is waited for while the panel starts again', () => {
		const text = JSON.stringify(
			generateCaddyConfig(
				{ domain: 'panel.test', port: 3900, socket: '/run/atc-panel/panel.sock', tls: true },
				[]
			)
		);
		expect(text).toContain('"load_balancing":{"try_duration":"15s"');
	});

	it('is where every question to the panel goes, and nobody is sent to its port', () => {
		const text = JSON.stringify(
			generateCaddyConfig(
				{
					domain: 'panel.test',
					port: 3900,
					socket: '/run/atc-panel/panel.sock',
					tls: true,
					passwordKey: 'k'.repeat(43)
				},
				[
					site({
						id: 'app',
						domains: ['app.test'],
						kind: 'proxy',
						upstream: '127.0.0.1:4001',
						rules: siteRulesSchema.parse({ auth: { user: 'a', hash: '$argon2id$x' } })
					})
				]
			)
		);
		expect(text.split('"dial":"unix//run/atc-panel/panel.sock"')).toHaveLength(3);
		expect(text).not.toContain('127.0.0.1:3900');
	});
});

describe('proxy token', () => {
	it('goes to the panel upstream only', () => {
		const c = generateCaddyConfig(
			{ domain: 'panel.test', port: 3900, tls: true, proxyToken: 'tok-123' },
			[site({ id: 'app', domains: ['app.test'], kind: 'proxy', upstream: '127.0.0.1:4001' })]
		);
		expect(JSON.stringify(c).split('tok-123')).toHaveLength(2);
		const proxies: { dial: string; set: Record<string, string[]> }[] = [];
		const walk = (v: unknown): void => {
			if (Array.isArray(v)) return v.forEach(walk);
			if (!v || typeof v !== 'object') return;
			const o = v as Record<string, unknown>;
			if (o.handler === 'reverse_proxy') {
				const up = o.upstreams as { dial: string }[];
				const h = o.headers as { request: { set: Record<string, string[]> } };
				proxies.push({ dial: up[0].dial, set: h.request.set });
			}
			Object.values(o).forEach(walk);
		};
		walk(c);
		const panel = proxies.filter((p) => p.dial === '127.0.0.1:3900');
		const app = proxies.filter((p) => p.dial === '127.0.0.1:4001');
		expect(panel.length).toBeGreaterThan(0);
		expect(app.length).toBeGreaterThan(0);
		for (const p of panel) expect(p.set['x-atc-proxy']).toEqual(['tok-123']);
		for (const p of app) expect(p.set['x-atc-proxy']).toBeUndefined();
	});
});

describe('what the generated routes promise', () => {
	type Handler = Record<string, unknown> & { handler: string; routes?: { handle?: Handler[] }[] };
	type Made = Record<string, unknown> & { handle: Handler[] };
	const routesOf = (c: Record<string, unknown>) =>
		(c as { apps: { http: { servers: { atc: { routes: Made[] } } } } }).apps.http.servers.atc
			.routes;
	const proxies = (hs: Handler[]): Handler[] =>
		hs.flatMap((h) =>
			h.handler === 'reverse_proxy' ? [h] : proxies((h.routes ?? []).flatMap((r) => r.handle ?? []))
		);
	const wildFirst = (wild: string, whole: string) =>
		generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, [
			site({ id: wild, domains: ['*.example.com'], kind: 'proxy', upstream: '127.0.0.1:4001' }),
			site({ id: whole, domains: ['blog.example.com'], kind: 'proxy', upstream: '127.0.0.1:4002' })
		]);

	it('tries a whole name before the wildcard that covers it, whatever the sites are called', () => {
		for (const [wild, whole] of [
			['a', 'b'],
			['b', 'a']
		]) {
			const ids = routesOf(wildFirst(wild, whole)).map((r) => r['@id'] as string);
			expect(ids.indexOf(`site-${whole}`), ids.join()).toBeLessThan(ids.indexOf(`site-${wild}`));
			expect(ids.indexOf(`site-${whole}:https`)).toBeLessThan(ids.indexOf(`site-${wild}:https`));
			expect(ids[1]).toBe('panel-https');
		}
	});

	it('gives a site with a whole and a wildcard name a route for each', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({
				id: 'both',
				domains: ['example.com', '*.example.com'],
				kind: 'proxy',
				upstream: '127.0.0.1:4001',
				tls: 'none'
			}),
			site({
				id: 'one',
				domains: ['shop.example.com'],
				kind: 'proxy',
				upstream: '127.0.0.1:4002',
				tls: 'none'
			})
		]);
		expect(routesOf(c).map((r) => r['@id'])).toEqual([
			'visit-notes',
			'site-both',
			'site-one',
			'site-both:wild',
			'panel'
		]);
		expect(routesOf(c)[3].match).toEqual([{ host: ['*.example.com'] }]);
	});

	it('closes idle connections to a target before the target does, and waits for a local one', () => {
		const c = generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, [
			site({ id: 'local', domains: ['a.test'], kind: 'proxy', upstream: '127.0.0.1:4001' }),
			site({ id: 'far', domains: ['b.test'], kind: 'proxy', upstream: '203.0.113.9:8080' }),
			site({ id: 'tls', domains: ['c.test'], kind: 'proxy', upstream: 'https://203.0.113.9:443' })
		]);
		const all = routesOf(c).flatMap((r) => proxies(r.handle));
		expect(all).toHaveLength(4);
		const of = (dial: string) => all.find((h) => JSON.stringify(h.upstreams).includes(dial))!;
		for (const dial of ['127.0.0.1:4001', '127.0.0.1:3900', '203.0.113.9:8080']) {
			const t = of(dial).transport as { keep_alive: { idle_timeout: string } };
			expect(parseInt(t.keep_alive.idle_timeout), dial).toBeLessThan(5);
		}
		expect(of('127.0.0.1:4001').load_balancing).toEqual({
			try_duration: '5s',
			try_interval: '250ms',
			retry_match: [{ method: ['NONE'] }]
		});
		expect(of('127.0.0.1:3900').load_balancing).toBeDefined();
		expect(of('203.0.113.9:8080').load_balancing).toBeUndefined();
	});

	it('gives the authorities the address and a second authority with it, and none without', () => {
		const panel = { domain: 'panel.test', port: 3900, tls: true };
		const tls = (c: Record<string, unknown>) => (c.apps as { tls?: unknown }).tls;
		expect(tls(generateCaddyConfig(panel, []))).toBeUndefined();
		expect(tls(generateCaddyConfig(panel, [], [], { email: 'a@example.org' }))).toEqual({
			automation: {
				policies: [
					{
						issuers: [
							{ module: 'acme', email: 'a@example.org' },
							{ module: 'acme', ca: 'https://acme.zerossl.com/v2/DV90', email: 'a@example.org' }
						]
					}
				]
			}
		});
		// the panel under an address keeps its own policy, in front
		const own = tls(
			generateCaddyConfig({ domain: null, port: 3900, tls: true, address: '203.0.113.5' }, [], [], {
				email: 'a@example.org'
			})
		) as { automation: { policies: { subjects?: string[] }[] } };
		expect(own.automation.policies.map((p) => p.subjects)).toEqual([['203.0.113.5'], undefined]);
	});

	// regression: Caddy drops such headers unless they are named
	it('names the request headers with an underscore or a dot that are passed on', () => {
		const server = (headers?: string[]) =>
			(
				generateCaddyConfig({ domain: null, port: 3900, tls: false }, [], [], { headers }) as {
					apps: { http: { servers: { atc: Record<string, unknown> } } };
				}
			).apps.http.servers.atc;
		expect(server()).not.toHaveProperty('expected_underscore_headers');
		expect(server()).not.toHaveProperty('expected_dot_headers');
		const s = server(['x_api_key', 'x.trace.id', 'a_b.c']);
		expect(s.expected_underscore_headers).toEqual(['x_api_key', 'a_b.c']);
		expect(s.expected_dot_headers).toEqual(['x.trace.id', 'a_b.c']);
	});

	it('lets no old server wait for ever after a load, and announces no HTTP/3', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, []) as unknown as {
			apps: { http: { grace_period: string; servers: { atc: { protocols: string[] } } } };
		};
		expect(c.apps.http.grace_period).toBe('10m');
		// a target that does not answer: a page instead of an empty 502
		expect(JSON.stringify(c)).toContain(
			'"errors":{"routes":[{"match":[{"expression":"{http.error.status_code} in [502, 503, 504]"}]'
		);
		expect(c.apps.http.servers.atc.protocols).toEqual(['h1', 'h2']);
	});

	it('writes header lines of one name as one header, when the answer is written', () => {
		expect(
			headerValues([
				{ name: 'Link', value: '<a>; rel=preload' },
				{ name: 'X-Frame-Options', value: 'DENY' },
				{ name: 'link', value: '<b>; rel=preload' }
			])
		).toEqual({ Link: ['<a>; rel=preload', '<b>; rel=preload'], 'X-Frame-Options': ['DENY'] });
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({
				id: 'h',
				domains: ['h.test'],
				kind: 'proxy',
				upstream: '127.0.0.1:4001',
				tls: 'none',
				rules: siteRulesSchema.parse({
					headers: [{ name: 'X-Frame-Options', value: 'SAMEORIGIN' }]
				})
			})
		]);
		expect(JSON.stringify(c)).toContain(
			'"response":{"deferred":true,"set":{"X-Frame-Options":["SAMEORIGIN"]}}'
		);
	});
});
