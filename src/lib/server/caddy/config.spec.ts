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
	it('spa static sites rewrite unknown paths to index.html', () => {
		const c = generateCaddyConfig({ domain: null, port: 3900, tls: false }, [
			site({ id: 's', domains: ['s.test'], kind: 'static', root: '/srv/s', spa: true })
		]);
		expect(JSON.stringify(c)).toContain('"try_files":["{http.request.uri.path}","/index.html"]');
	});
});
