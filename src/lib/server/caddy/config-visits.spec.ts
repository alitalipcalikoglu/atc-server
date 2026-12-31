import { describe, expect, it } from 'vitest';
import { siteRulesSchema, siteSchema, type Site } from '#lib/server/caddy/site-schema.js';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';

const site = (o: Partial<Site> & Pick<Site, 'id' | 'domains' | 'kind'>): Site =>
	siteSchema.parse(o);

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
