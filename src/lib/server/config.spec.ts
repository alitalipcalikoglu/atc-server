import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.js';

const KEY = Buffer.alloc(32, 1).toString('base64');

describe('parseConfig', () => {
	it('applies defaults outside production and warns about the dev key', () => {
		const warnings: string[] = [];
		const c = parseConfig({}, (m) => warnings.push(m));
		expect(c.PORT).toBe(3900);
		expect(c.HOST).toBe('127.0.0.1');
		expect(c.DATA_DIR).toBe('/var/lib/atc-server');
		expect(c.DATABASE_URL).toBe('/var/lib/atc-server/panel.db');
		expect(c.AGENT_SOCKET).toBe('/run/atc-server/agent.sock');
		expect(c.LOG_LEVEL).toBe('info');
		expect(c.SESSION_SECURE).toBe(false);
		expect(c.ORIGIN).toBeUndefined();
		expect(warnings).toHaveLength(1);
	});

	it('derives DATABASE_URL from DATA_DIR and defaults SESSION_SECURE to true in production', () => {
		const c = parseConfig({ NODE_ENV: 'production', APP_KEY: KEY, DATA_DIR: '/data' });
		expect(c.DATABASE_URL).toBe('/data/panel.db');
		expect(c.SESSION_SECURE).toBe(true);
		expect(c.APP_KEY).toBe(KEY);
	});

	it('lets SESSION_SECURE and DATABASE_URL be overridden', () => {
		const c = parseConfig({
			NODE_ENV: 'production',
			APP_KEY: KEY,
			SESSION_SECURE: 'false',
			DATABASE_URL: '/x/y.db',
			PORT: '4000'
		});
		expect(c.SESSION_SECURE).toBe(false);
		expect(c.DATABASE_URL).toBe('/x/y.db');
		expect(c.PORT).toBe(4000);
	});

	// audit 2026-12-23: the panel took `1`, its own server, the agent and the setup only `true`
	it('reads SESSION_SECURE as every other part does, and refuses what means nothing', () => {
		const at = (value: string | undefined) =>
			parseConfig({ NODE_ENV: 'production', APP_KEY: KEY, SESSION_SECURE: value }).SESSION_SECURE;
		expect([at('true'), at('1'), at('false'), at('0'), at(''), at(undefined)]).toEqual([
			true,
			true,
			false,
			false,
			true,
			true
		]);
		expect(() => at('yes')).toThrow(/SESSION_SECURE is "yes"/);
		expect(parseConfig({ SESSION_SECURE: '' }).SESSION_SECURE).toBe(false);
	});

	// review (whole-project analysis): one stray variable would have shown made-up data on a live server
	it('refuses the stand-ins of the E2E runs in production, and only one place asks for them', () => {
		const env = { NODE_ENV: 'production', APP_KEY: KEY, DATA_DIR: '/data' };
		expect(() => parseConfig({ ...env, ATC_E2E_FAKE_STATS: '1' })).toThrow(/ATC_E2E_FAKE_STATS/);
		expect(() => parseConfig({ ATC_E2E_FAKE_STATS: '1' })).not.toThrow();
		const readers = execFileSync(
			'grep',
			['-rlE', String.raw`process\.env\.ATC_E2E_FAKE_STATS === `, 'src', '--exclude=*.spec.ts'],
			{ encoding: 'utf8' }
		);
		expect(readers.trim().split('\n')).toEqual(['src/lib/server/fake.ts']);
	});
	it('requires APP_KEY in production', () => {
		expect(() => parseConfig({ NODE_ENV: 'production' })).toThrow(/APP_KEY/);
	});

	it('rejects an APP_KEY that is not 32 bytes of base64', () => {
		expect(() => parseConfig({ APP_KEY: 'short' })).toThrow(/APP_KEY/);
		expect(() => parseConfig({ APP_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/APP_KEY/);
		expect(() => parseConfig({ APP_KEY: '!!!' + KEY })).toThrow(/APP_KEY/);
	});

	it('rejects invalid values', () => {
		expect(() => parseConfig({ PORT: 'abc', APP_KEY: KEY })).toThrow(/PORT/);
		expect(() => parseConfig({ ORIGIN: 'not a url', APP_KEY: KEY })).toThrow(/ORIGIN/);
		expect(() => parseConfig({ LOG_LEVEL: 'loud', APP_KEY: KEY })).toThrow(/LOG_LEVEL/);
	});

	it('treats empty strings as unset and returns a frozen object', () => {
		const c = parseConfig({ PORT: '', APP_KEY: KEY });
		expect(c.PORT).toBe(3900);
		expect(Object.isFrozen(c)).toBe(true);
	});
});
