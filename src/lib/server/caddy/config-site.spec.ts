import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_RANGES } from '#lib/cloudflare.js';
import { siteRulesSchema, siteSchema, type Site } from '#lib/server/caddy/site-schema.js';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';

const site = (o: Partial<Site> & Pick<Site, 'id' | 'domains' | 'kind'>): Site =>
	siteSchema.parse(o);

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
