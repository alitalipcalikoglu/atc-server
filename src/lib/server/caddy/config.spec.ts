import { describe, expect, it } from 'vitest';
import { domainSchema, generateCaddyConfig, siteSchema, type Site } from './config.js';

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
		expect(server.routes.map((r) => r['@id'])).toEqual(['site-a', 'panel']);
		expect(server.routes[1].match).toBeUndefined();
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
		expect(json).not.toContain('off.test');
		expect(json).toContain('"host":["panel.test"]');
		expect(json).not.toContain('automatic_https');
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
});

// regression (user report): local processes could pose as any visitor address; Caddy now vouches
// for the forwarded address with a token, which it must send to the panel and to no hosted site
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

// regression: behind Cloudflare's proxy every visitor had Cloudflare's address (login limits, audit)
describe("Cloudflare's visitor address", () => {
	it('is believed from Cloudflare only, and is what the apps and the panel get', () => {
		const c = generateCaddyConfig({ domain: 'panel.test', port: 3900, tls: true }, []);
		const server = (c.apps as { http: { servers: { atc: Record<string, unknown> } } }).http.servers
			.atc;
		expect(server.client_ip_headers).toEqual(['CF-Connecting-IP']);
		const ranges = (server.trusted_proxies as { source: string; ranges: string[] }).ranges;
		expect(ranges).toContain('173.245.48.0/20');
		expect(ranges).not.toContain('0.0.0.0/0');
		expect(JSON.stringify(c)).toContain('"X-Forwarded-For":["{http.vars.client_ip}"]');
	});
});
