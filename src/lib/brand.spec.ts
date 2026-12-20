import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APP_NAME, appName } from './brand.js';

const files = (dir: string, ext: RegExp): string[] =>
	readdirSync(dir).flatMap((f) => {
		const p = join(dir, f);
		if (statSync(p).isDirectory()) return f === 'paraglide' ? [] : files(p, ext);
		return ext.test(f) ? [p] : [];
	});

// regression (user report): the Server page said "ATC Server" whatever the app name in the general
// settings was. The name shown to people comes only from appName(); code comments may name it.
describe('app name', () => {
	it('is never written into a message', () => {
		for (const lang of ['tr', 'en']) {
			const msgs = JSON.parse(readFileSync(`messages/${lang}.json`, 'utf8')) as Record<
				string,
				string
			>;
			const hits = Object.entries(msgs).filter(([, v]) => v.includes(DEFAULT_APP_NAME));
			expect(hits, lang).toEqual([]);
		}
	});

	it('is never written into page or server code outside comments', () => {
		const hits = files('src', /\.(svelte|ts)$/)
			.filter((p) => !p.endsWith('brand.ts') && !p.includes('.spec.') && !p.includes('-fake.'))
			.flatMap((p) =>
				readFileSync(p, 'utf8')
					.split('\n')
					.filter((l) => l.includes(`'${DEFAULT_APP_NAME}`) || l.includes(`"${DEFAULT_APP_NAME}`))
					.map((l) => `${p}: ${l.trim()}`)
			);
		expect(hits).toEqual([]);
	});

	it('falls back to the default only when none is set', () => {
		expect(appName('  Acme panel ')).toBe('Acme panel');
		expect(appName('')).toBe(DEFAULT_APP_NAME);
		expect(appName(null)).toBe(DEFAULT_APP_NAME);
	});
});
