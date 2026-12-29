import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_RANGES } from '#lib/cloudflare.js';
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
					{ include?: string[]; exclude?: string[]; level?: string; writer?: { output: string } }
				>;
			};
		};
		const { default: rest, access, admin } = c.logging.logs;
		expect(rest?.exclude).toContain('http.log.access');
		expect(rest?.writer).toBeUndefined();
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

describe('a site open to its owner alone', () => {
	const UNTIL = '2027-01-01T00:00:00.000Z';
	let gateUntil: string | null = UNTIL;
	const text = (tls: 'auto' | 'none') =>
		JSON.stringify(
			generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, [
				site({
					id: 'app',
					domains: ['app.test'],
					kind: 'proxy',
					upstream: '127.0.0.1:4001',
					tls,
					rules: siteRulesSchema.parse({ gate: 'k'.repeat(24), gateUntil })
				})
			])
		);
	it('gives the cookie for the key and turns everybody else away', () => {
		const auto = text('auto');
		expect(auto).toContain(`"query":{"key":["${'k'.repeat(24)}"]}`);
		// for the link and for the cookie it gave: neither counts any longer than that
		expect(auto.split('int({time.now.unix}) < 1798761600')).toHaveLength(3);
		gateUntil = null;
		expect(text('auto').split('int({time.now.unix}) < 0')).toHaveLength(3);
		gateUntil = UNTIL;
		expect(auto).toContain('Max-Age=604800; Secure');
		expect(auto).toContain('Bu site henüz açılmadı');
		expect(auto.indexOf('/.atc-open')).toBeLessThan(auto.indexOf('127.0.0.1:4001'));
		expect(text('none')).not.toContain('Max-Age=604800; Secure');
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

describe('what stands in front of and behind a site', () => {
	const panel = { domain: 'panel.test', port: 3900, tls: true, proxyToken: 'tok' };
	const proxy = (o: Partial<Site> = {}) =>
		site({ id: 'a', domains: ['a.test'], kind: 'proxy', upstream: '127.0.0.1:4001', ...o });

	it('asks an https upstream over TLS: a name checked and under its own name, a private one not', () => {
		const named = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://shop.example.com:443' })])
		);
		expect(named).toContain('"dial":"shop.example.com:443"');
		expect(named).toContain('"tls":{"server_name":"shop.example.com"}');
		expect(named).toContain('"Host":["shop.example.com"]');
		expect(named).not.toContain('insecure_skip_verify');
		const lan = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://10.0.0.5:8443' })])
		);
		expect(lan).toContain('"dial":"10.0.0.5:8443"');
		expect(lan).toContain('"insecure_skip_verify":true');
		expect(lan).toContain('"Host":["{http.request.hostport}"]');
		// a public address has a certificate to check
		const pub = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://203.0.113.9:8443' })])
		);
		expect(pub).not.toContain('insecure_skip_verify');
	});

	// regression: a name that starts like a private address (10.example.com) counted as one, and its
	// certificate was never checked
	it('checks the certificate of every name, and of a local address when the site says so', () => {
		const like = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://10.example.com:443' })])
		);
		expect(like).toContain('"tls":{"server_name":"10.example.com"}');
		expect(like).not.toContain('insecure_skip_verify');
		const sure = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://10.0.0.5:8443', verify: true })])
		);
		expect(sure).not.toContain('insecure_skip_verify');
		const named = JSON.stringify(
			generateCaddyConfig(panel, [proxy({ upstream: 'https://nas.lan:443', verify: false })])
		);
		expect(named).toContain('"tls":{"server_name":"nas.lan","insecure_skip_verify":true}');
	});

	it('sends paths elsewhere, the longest first, and keeps a VPN-only app closed behind one', () => {
		const c = generateCaddyConfig(panel, [
			proxy({
				paths: [
					{ path: '/api', strip: true, upstream: '127.0.0.1:5000' },
					{ path: '/api/v2', strip: false, upstream: '127.0.0.1:5002', vpn: ['10.88.0.2'] },
					{ path: '/gone', strip: false }
				]
			})
		]);
		const routes = (c as never as { apps: { http: { servers: { atc: { routes: never[] } } } } })
			.apps.http.servers.atc.routes as {
			'@id': string;
			handle: { routes: Record<string, unknown>[] }[];
		}[];
		const sub = routes.find((r) => r['@id'] === 'site-a')?.handle[0].routes ?? [];
		expect(sub.map((r) => r.match)).toEqual([
			[{ path: ['/api/v2', '/api/v2/*'] }],
			[{ path: ['/gone', '/gone/*'] }],
			[{ path: ['/api', '/api/*'] }],
			undefined
		]);
		expect(JSON.stringify(sub[0])).toContain('"remote_ip":{"ranges":["10.88.0.2/32"]}');
		expect(JSON.stringify(sub[1])).toContain('"status_code":503');
		expect(JSON.stringify(sub[2])).toContain('"strip_path_prefix":"/api"');
		expect(JSON.stringify(sub[0])).not.toContain('strip_path_prefix');
	});

	it('believes only the trusted proxies, and tells the panel and the sites the visitor alone', () => {
		const plain = JSON.stringify(generateCaddyConfig(panel, [proxy()]));
		expect(plain).not.toContain('trusted_proxies');
		// without a proxy in front the visitor is the connecting address
		expect(plain).toContain('"X-Forwarded-For":["{http.vars.client_ip}"]');
		const c = generateCaddyConfig(panel, [proxy()], [], { trusted: ['10.0.0.0/8'] });
		expect(c).toMatchObject({
			apps: {
				http: {
					servers: {
						atc: {
							trusted_proxies: { source: 'static', ranges: ['10.0.0.0/8'] },
							trusted_proxies_strict: 1,
							client_ip_headers: ['X-Forwarded-For']
						}
					}
				}
			}
		});
		// panel and site
		expect(JSON.stringify(c).split('"X-Forwarded-For":["{http.vars.client_ip}"]')).toHaveLength(3);
	});

	it('orders no certificate for a name the owner brought one for, the panel included', () => {
		const c = generateCaddyConfig(
			panel,
			[proxy({ domains: ['a.test', 'b.test'] })],
			[{ certificate: '/c.crt', key: '/c.key' }],
			{ uploaded: (d) => d === 'a.test' || d === 'panel.test' }
		);
		expect(c).toMatchObject({
			apps: {
				http: {
					servers: { atc: { automatic_https: { skip_certificates: ['panel.test', 'a.test'] } } }
				}
			}
		});
	});

	// regression: an origin certificate of the owner's covered the mail server's name, Caddy
	// ordered none, and no mail program took the one that was there
	it('orders one for the mail server when the owner’s is not one everybody accepts', () => {
		const of = (known: boolean) => {
			const c = generateCaddyConfig(panel, [], [{ certificate: '/c.crt', key: '/c.key' }], {
				mail: 'mail.a.test',
				uploaded: (d) => d === 'mail.a.test',
				uploadedTrusted: () => known
			});
			return (c.apps as { http: { servers: { atc: { automatic_https?: object } } } }).http.servers
				.atc.automatic_https;
		};
		expect(of(true)).toEqual({ skip_certificates: ['mail.a.test'] });
		expect(of(false)).toEqual({ ignore_loaded_certificates: true });
	});

	// regression: behind Cloudflare's proxy every visitor had Cloudflare's address; then a
	// CF-Connecting-IP header passed on by another trusted proxy could name any address
	it("finds the visitor behind Cloudflare by the end of X-Forwarded-For, never Cloudflare's header", () => {
		const c = generateCaddyConfig(panel, [proxy()], [], {
			trusted: [...CLOUDFLARE_RANGES, '10.0.0.0/8']
		});
		const server = (c.apps as { http: { servers: { atc: Record<string, unknown> } } }).http.servers
			.atc;
		expect(server.client_ip_headers).toEqual(['X-Forwarded-For']);
		expect(server.trusted_proxies_strict).toBe(1);
		const ranges = (server.trusted_proxies as { ranges: string[] }).ranges;
		expect(ranges).toContain('173.245.48.0/20');
		expect(ranges).not.toContain('0.0.0.0/0');
		expect(JSON.stringify(c)).not.toContain('CF-Connecting-IP');
	});

	// regression: an address of Cloudflare alone does not say through whose account a request
	// came. With an authority given, a connection from those addresses must show its certificate
	it('asks a certificate of the connections that must prove themselves, and of no other', () => {
		type Server = {
			tls_connection_policies?: Record<string, unknown>[];
			routes: { '@id'?: string; match?: unknown[]; handle: unknown[]; terminal?: boolean }[];
		};
		const serverOf = (c: Record<string, unknown>): Server =>
			(c.apps as { http: { servers: { atc: Server } } }).http.servers.atc;
		const plain = serverOf(generateCaddyConfig(panel, [proxy()], [], { trusted: ['10.0.0.0/8'] }));
		expect(plain.tls_connection_policies).toBeUndefined();
		expect(plain.routes.some((r) => r['@id'] === 'proven-plain')).toBe(false);

		const proven = { ranges: ['173.245.48.0/20', '2400:cb00::/32'], cas: ['QUJD'] };
		const s = serverOf(
			generateCaddyConfig(panel, [proxy()], [], { trusted: proven.ranges, proven })
		);
		expect(s.tls_connection_policies).toEqual([
			{
				match: { remote_ip: { ranges: proven.ranges } },
				client_authentication: {
					ca: { provider: 'inline', trusted_ca_certs: ['QUJD'] },
					mode: 'require_and_verify'
				}
			},
			// everybody else connects as before
			{}
		]);
		// no certificate can be shown over plain HTTP: sent to HTTPS before any site or the panel
		expect(s.routes[1]).toEqual({
			'@id': 'proven-plain',
			match: [{ remote_ip: { ranges: proven.ranges }, protocol: 'http' }],
			handle: [
				{
					handler: 'static_response',
					status_code: 308,
					headers: { Location: ['https://{http.request.host}{http.request.uri}'] }
				}
			],
			terminal: true
		});
		// nothing to ask for without an authority, or without anybody to ask it of
		for (const none of [
			{ ranges: proven.ranges, cas: [] },
			{ ranges: [], cas: ['QUJD'] }
		])
			expect(
				serverOf(generateCaddyConfig(panel, [proxy()], [], { proven: none }))
					.tls_connection_policies
			).toBeUndefined();
	});

	// regression: a panel without a domain had plain http and nothing else. No public
	// authority signs an address, so Caddy's own does, for the one address the panel is opened at
	it('serves the panel over HTTPS under its address with a certificate of its own authority', () => {
		type Server = {
			listen: string[];
			tls_connection_policies?: Record<string, unknown>[];
			automatic_https?: unknown;
			routes: { '@id'?: string; match?: Record<string, unknown>[]; terminal?: boolean }[];
		};
		type Tls = {
			certificates: { automate?: string[]; load_files?: unknown[] };
			automation?: { policies: unknown[] };
		};
		const parts = (c: Record<string, unknown>) => {
			const apps = c.apps as { http: { servers: { atc: Server } }; tls?: Tls };
			return { server: apps.http.servers.atc, tls: apps.tls };
		};
		const own = { domain: null, port: 3900, tls: true, address: '203.0.113.7' };
		const { server, tls } = parts(generateCaddyConfig(own, [proxy({ tls: 'none' })]));
		expect(server.listen).toEqual([':80', ':443']);
		// the sites first; then whatever came over plain http goes to HTTPS, and the panel is last
		expect(server.routes.map((r) => r['@id'])).toEqual([
			'visit-notes',
			'site-a',
			'panel-https',
			'panel'
		]);
		expect(server.routes[2].match).toEqual([{ protocol: 'http' }]);
		expect(server.routes[3].match).toBeUndefined();
		// a browser that opens an address names no host: it is shown the panel's certificate
		expect(server.tls_connection_policies).toEqual([{ default_sni: '203.0.113.7' }]);
		expect(tls).toEqual({
			certificates: { automate: ['203.0.113.7'] },
			automation: {
				policies: [{ subjects: ['203.0.113.7'], issuers: [{ module: 'internal' }] }]
			}
		});

		// beside the certificates the panel brought, and behind the connections that prove themselves
		const proven = { ranges: ['173.245.48.0/20'], cas: ['QUJD'] };
		const loaded = [{ certificate: '/c/a.crt', key: '/c/a.key' }];
		const both = parts(
			generateCaddyConfig(own, [proxy({ ownCert: true })], loaded, { proven, trusted: [] })
		);
		expect(both.tls?.certificates).toEqual({ load_files: loaded, automate: ['203.0.113.7'] });
		expect(both.server.tls_connection_policies).toHaveLength(2);
		expect(both.server.tls_connection_policies?.[0]).toHaveProperty('client_authentication');
		expect(both.server.tls_connection_policies?.[1]).toEqual({ default_sni: '203.0.113.7' });
		// regression: beside a client certificate Caddy refuses (421) every request whose host is not
		// the name of the handshake, and a browser that opens an address names none
		expect((both.server as { strict_sni_host?: boolean }).strict_sni_host).toBe(false);
		expect((server as { strict_sni_host?: boolean }).strict_sni_host).toBeUndefined();
		expect(both.server.routes.map((r) => r['@id'])).toEqual([
			'visit-notes',
			'proven-plain',
			'site-a:https',
			'site-a',
			'panel-https',
			'panel'
		]);

		// plain http, a domain, or no address to make it for: nothing of it
		for (const other of [
			{ domain: null, port: 3900, tls: false, address: '203.0.113.7' },
			{ domain: 'panel.test', port: 3900, tls: true, address: null },
			{ domain: null, port: 3900, tls: true }
		]) {
			const none = parts(generateCaddyConfig(other, [proxy({ tls: 'none' })]));
			expect(none.tls, JSON.stringify(other)).toBeUndefined();
			expect(none.server.tls_connection_policies).toBeUndefined();
			expect(
				none.server.routes.filter(
					(r) => !r.match && !['visit-notes', 'panel', 'no-site'].includes(r['@id'] ?? '')
				)
			).toEqual([]);
		}
	});
});

describe('the visits of a site', () => {
	const logged = (log: boolean, logQuery = true) =>
		generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, [
			site({
				id: 'shop',
				domains: ['shop.test', '*.shop.test'],
				kind: 'static',
				root: '/srv/shop',
				rules: siteRulesSchema.parse({ log, logQuery })
			}),
			site({ id: 'blog', domains: ['blog.shop.test'], kind: 'static', root: '/srv/blog' })
		]) as {
			logging: { logs: Record<string, { exclude?: string[]; writer?: { filename: string } }> };
			apps: { http: { servers: { atc: { logs: unknown } } } };
		};

	it('go to a file of its own and to no other', () => {
		const c = logged(true);
		// regression: the log of everything else had the headers of a request in it, and in them the
		// secret of a push service
		const shared = (c as unknown as { logging: { logs: { access: { encoder: unknown } } } }).logging
			.logs.access.encoder;
		expect(shared).toMatchObject({
			format: 'filter',
			fields: { 'request>headers': { filter: 'delete' }, resp_headers: { filter: 'delete' } }
		});
		expect(c.logging.logs['site-shop'].writer?.filename).toBe('/var/log/caddy/site-shop.log');
		expect(c.logging.logs.access.exclude).toEqual([
			'http.log.access.none',
			'http.log.access.site-shop',
			'http.log.access.site-blog'
		]);
		expect(c.apps.http.servers.atc.logs).toEqual({
			default_logger_name: 'access',
			logger_names: {
				'shop.test': ['site-shop'],
				'*.shop.test': ['site-shop'],
				'blog.shop.test': ['site-blog']
			}
		});
	});

	// regression: a reset link, a session or a client secret in an address was written down as it was
	it('hide the names known for secrets, and leave the whole query out where the owner says so', () => {
		type Uri = { filter: string; actions?: { parameter: string }[] };
		const uri = (query: boolean, name: string) => {
			const logs = logged(true, query).logging.logs as unknown as Record<
				string,
				{ encoder: { fields: Record<string, Uri> } }
			>;
			return logs[name].encoder.fields['request>uri'];
		};
		expect(uri(true, 'site-shop').actions?.map((a) => a.parameter)).toEqual(
			expect.arrayContaining([
				'refresh_token',
				'id_token',
				'client_secret',
				'jwt',
				'session',
				'otp'
			])
		);
		expect(uri(false, 'site-shop')).toEqual({ filter: 'regexp', regexp: '\\?.*$', value: '' });
		expect(uri(false, 'site-blog').filter).toBe('query');
	});

	it('are written nowhere when its log is off; the site of a name under its wildcard keeps its own', () => {
		const c = logged(false);
		expect(c.logging.logs['site-shop']).toBeUndefined();
		expect(c.logging.logs['site-blog']).toBeDefined();
		expect(c.apps.http.servers.atc.logs).toMatchObject({
			logger_names: { '*.shop.test': ['none'], 'blog.shop.test': ['site-blog'] }
		});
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
			try_interval: '250ms'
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
