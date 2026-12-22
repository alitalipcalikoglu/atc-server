import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as m from '#lib/paraglide/messages.js';

// review (whole-project analysis): the English texts had one form for every number ("1 sessions
// ended"). Turkish needs none: a noun after a number stays singular.
describe('English plurals', () => {
	const en = { locale: 'en' } as const;
	it('says one thing in the singular and several in the plural', () => {
		expect(m.sessions_revoked({ count: 1 }, en)).toBe('1 session ended.');
		expect(m.sessions_revoked({ count: 3 }, en)).toBe('3 sessions ended.');
		expect(m.sessions_revoked({ count: 0 }, en)).toBe('0 sessions ended.');
		expect(m.vpn_off_desc({ count: 1 }, en)).toContain('1 device is disconnected');
		expect(m.vpn_off_desc({ count: 2 }, en)).toContain('2 devices are disconnected');
		expect(m.sessions_revoked({ count: 1 }, { locale: 'tr' })).toBe('1 oturum sonlandırıldı.');
	});
	it('handles two numbers in one text', () => {
		const text = (repos: number, snapshots: number) =>
			m.backup_stat_repos_hint({ repos, snapshots }, en);
		expect(text(1, 1)).toBe('1 repository · 1 snapshot');
		expect(text(1, 5)).toBe('1 repository · 5 snapshots');
		expect(text(2, 1)).toBe('2 repositories · 1 snapshot');
	});
	it('leaves no counted noun with a single form', () => {
		const all = JSON.parse(readFileSync('messages/en.json', 'utf8')) as Record<string, unknown>;
		const single = Object.entries(all).filter(
			([, v]) => typeof v === 'string' && /\{count\} [a-z]+s\b/.test(v)
		);
		expect(single.map(([k]) => k)).toEqual([]);
	});
});
