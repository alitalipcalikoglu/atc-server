import { describe, expect, it } from 'vitest';
import { certRows, type CertFile } from './certs.js';

const now = Date.parse('2026-12-16T00:00:00Z');
const day = 86_400_000;
const cert = (id: string, domain: string, from: number, to: number): CertFile => ({
	id,
	domain,
	sans: [domain],
	issuer: 'CA',
	notBefore: new Date(now + from * day).toISOString(),
	notAfter: new Date(now + to * day).toISOString()
});

describe('certRows', () => {
	it('tells who uses a certificate, how long it lasts and when it renews', () => {
		const [row] = certRows(
			[cert('le/a.test', 'a.test', -30, 60)],
			[
				{ domain: 'a.test', owner: 'site' as const, site: 'Blog' },
				{ domain: 'a.test', owner: 'panel' as const, site: null },
				{ domain: 'a.test', owner: 'mail' as const, site: null }
			],
			now,
			7
		);
		expect(row).toMatchObject({
			used: true,
			sites: ['Blog'],
			panel: true,
			mail: true,
			state: 'valid',
			daysLeft: 60,
			renewsAt: new Date(now + 30 * day).toISOString()
		});
	});
	it('counts one that is only kept for no domain', () => {
		const rows = certRows(
			[{ ...cert('atc-dns/*.a.test', '*.a.test', -1, 89), idle: true }],
			[{ domain: 'x.a.test', owner: 'site' as const, site: 'X' }],
			now,
			7
		);
		expect(rows.map((r) => [r.domain, r.used, r.state])).toEqual([
			['x.a.test', true, 'renewal_due'],
			['*.a.test', false, 'valid']
		]);
	});
	it('puts unused and expired certificates last and waiting domains in between the used ones', () => {
		const rows = certRows(
			[cert('le/old.test', 'old.test', -100, -10), cert('le/b.test', 'b.test', -1, 89)],
			[
				{ domain: 'b.test', owner: 'site' as const, site: 'B' },
				{ domain: 'a.test', owner: 'site' as const, site: 'A' }
			],
			now,
			7
		);
		expect(rows.map((r) => [r.domain, r.used, r.state, r.id])).toEqual([
			['a.test', true, 'renewal_due', null],
			['b.test', true, 'valid', 'le/b.test'],
			['old.test', false, 'expired', 'le/old.test']
		]);
	});
	// regression: the list always used 7 days, whatever the alert rule said
	it('calls a certificate late at the days the alert rule sets', () => {
		const state = (days: number) =>
			certRows(
				[cert('le/a.test', 'a.test', -80, 10)],
				[{ domain: 'a.test', owner: 'site' as const, site: 'A' }],
				now,
				days
			)[0].state;
		expect(state(7)).toBe('valid');
		expect(state(14)).toBe('renewal_due');
	});
	it('of two certificates for one domain only the longer one is in use', () => {
		const rows = certRows(
			[cert('zero/a.test', 'a.test', -80, 5), cert('le/a.test', 'a.test', -1, 89)],
			[{ domain: 'a.test', owner: 'site' as const, site: 'A' }],
			now,
			7
		);
		expect(rows.filter((r) => r.used).map((r) => r.id)).toEqual(['le/a.test']);
	});
	it('a wildcard certificate serves its subdomains', () => {
		const rows = certRows(
			[cert('le/wildcard_.a.test', '*.a.test', -1, 89)],
			[{ domain: 'www.a.test', owner: 'site' as const, site: 'A' }],
			now,
			7
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.sites).toEqual(['A']);
	});
});
