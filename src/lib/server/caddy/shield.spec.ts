// The request limit and the firewall in the config: only for the Caddy that has them, and in the
// place where they cost least.
import { describe, expect, it } from 'vitest';
import { generateCaddyConfig } from './config.js';
import { holdsBack, needsFilter, wafDirectives, wafRoute } from './shield.js';
import { siteRulesSchema, siteSchema } from './site-schema.js';

const rules = siteRulesSchema.parse({
	limits: [
		{ path: '*', events: 600, seconds: 60 },
		{ path: '/login', events: 10, seconds: 60 }
	],
	waf: { mode: 'block', skip: [942100], open: [] },
	allow: ['198.51.100.7'],
	auth: { user: 'u', hash: 'h' }
});
const config = (filter: boolean, given = rules): string =>
	JSON.stringify(
		generateCaddyConfig(
			{ domain: null, port: 3000, tls: false, passwordKey: 'k'.repeat(44) },
			[
				siteSchema.parse({
					id: 'shop',
					domains: ['shop.test'],
					kind: 'proxy',
					upstream: '127.0.0.1:4000',
					rules: given
				})
			],
			[],
			{ filter }
		)
	);

describe('the request limit and the firewall of a site', () => {
	it('stay out of the config of a Caddy that does not have them', () => {
		const plain = config(false);
		expect(plain).not.toContain('"rate_limit"');
		expect(plain).not.toContain('"handler":"waf"');
		// regression: the site was served without the protection its owner had switched on
		expect(plain).not.toContain('127.0.0.1:4000');
		expect(plain).toContain('"status_code":503');
	});

	it('close no site whose firewall only watches: the rest of its rules stays', () => {
		const watching = { ...rules, limits: [], waf: { ...rules.waf, mode: 'watch' as const } };
		const plain = config(false, watching);
		expect(plain).toContain('127.0.0.1:4000');
		expect(plain).toContain('198.51.100.7');
		expect(plain).not.toContain('"handler":"waf"');
		expect([holdsBack(watching), holdsBack(rules), holdsBack(null)]).toEqual([false, true, false]);
	});

	it('come after the address list; the firewall after the password', () => {
		const c = config(true);
		const at = (part: string): number => {
			expect(c).toContain(part);
			return c.indexOf(part);
		};
		expect(at('198.51.100.7')).toBeLessThan(at('"handler":"rate_limit"'));
		expect(at('"handler":"rate_limit"')).toBeLessThan(at('Authorization'));
		expect(at('Authorization')).toBeLessThan(at('"handler":"waf"'));
		// a line for every path would match nothing as `*`
		expect(c).toContain('"shop-0":{"key"');
		expect(c).toContain('"shop-1":{"match":[{"path":["/login"]}]');
	});

	it('keep the firewall off the paths named, and on every other', () => {
		const [route] = wafRoute({ mode: 'block', skip: [], open: ['/wp-admin/*'] }, true);
		expect(route?.match).toEqual([{ not: [{ path: ['/wp-admin/*'] }] }]);
		expect(wafRoute({ mode: 'block', skip: [], open: [] }, true)[0]).not.toHaveProperty('match');
		// a site saved before there were such paths
		expect(siteRulesSchema.parse({ waf: { mode: 'watch', skip: [] } }).waf.open).toEqual([]);
	});

	it('need the build only when one of them is on', () => {
		const off = siteRulesSchema.parse({});
		expect(needsFilter(off)).toBe(false);
		expect(needsFilter(null)).toBe(false);
		expect(needsFilter({ ...off, waf: { mode: 'watch', skip: [], open: [] } })).toBe(true);
	});

	// regression: Caddy kept the firewall over the load that changed its log, and it wrote on into
	// the log of before, with what visitors had typed
	it('are another firewall when its log is another one', () => {
		const waf = { mode: 'block' as const, skip: [], open: [] };
		expect(wafDirectives(waf, true)).not.toBe(wafDirectives(waf, false));
	});

	it('only watch when told so, and leave out the rules named', () => {
		expect(wafDirectives({ mode: 'watch', skip: [], open: [] }, true)).toMatch(
			/SecRuleEngine DetectionOnly$/
		);
		const block = wafDirectives({ mode: 'block', skip: [942100, 941160], open: [] }, true);
		expect(block).toMatch(/SecRuleEngine On$/);
		expect(block).toContain('\nSecRuleRemoveById 942100 941160\n');
	});
});
