import { describe, expect, it } from 'vitest';
import { aton, leadsToPanel, ownAddresses } from './panel-target.js';

const panel = { port: 3900, domain: 'panel.example.com' };
const own = ['203.0.113.10', '10.8.0.1'];

describe('an address read as the C library reads it', () => {
	it('takes every form of an IPv4 address', () => {
		expect(aton('127.0.0.1')).toBe(0x7f000001);
		expect(aton('127.1')).toBe(0x7f000001);
		expect(aton('127.0.1')).toBe(0x7f000001);
		expect(aton('2130706433')).toBe(0x7f000001);
		expect(aton('0x7f.0.0.1')).toBe(0x7f000001);
		expect(aton('0x7f000001')).toBe(0x7f000001);
		expect(aton('0177.0.0.01')).toBe(0x7f000001);
		expect(aton('255.255.255.255')).toBe(0xffffffff);
		expect(aton('0')).toBe(0);
	});
	it('takes no name and nothing out of range', () => {
		for (const host of ['', 'example.com', '1.2.3.4.5', '256.0.0.1', '1.2.3.256', '1..2', 'a.b'])
			expect(aton(host), host).toBeNull();
		expect(aton('4294967296')).toBeNull();
		expect(aton('1.16777216')).toBeNull();
	});
});

// audit 2026-12-23: a site could be sent to the panel's own port; the panel's VPN-only access was
// gone under that site's name
describe('a target that is the panel itself', () => {
	it('is every local address, the own addresses and the own name, on the port of the panel', () => {
		for (const target of [
			'127.0.0.1:3900',
			'localhost:3900',
			'app.localhost:3900',
			'127.9.9.9:3900',
			'127.1:3900',
			'2130706433:3900',
			'0x7f.0.0.1:3900',
			'0.0.0.0:3900',
			'0:3900',
			'203.0.113.10:3900',
			'10.8.0.1:3900',
			'panel.example.com:3900',
			'https://127.0.0.1:3900',
			'https://panel.example.com:3900',
			'LOCALHOST:3900',
			'localhost.:3900'
		])
			expect(leadsToPanel(target, panel, own), target).toBe(true);
	});

	it('is no other port and no other server', () => {
		for (const target of [
			'127.0.0.1:3000',
			'localhost:39000',
			'203.0.113.11:3900',
			'10.0.0.5:3900',
			'other.example.com:3900',
			'https://example.com:443',
			'127.0.0.1',
			'app:shop'
		])
			expect(leadsToPanel(target, panel, own), target).toBe(false);
		// a panel without a name of its own
		expect(leadsToPanel('panel.example.com:3900', { port: 3900 }, own)).toBe(false);
	});

	it('knows the addresses of this server', () => {
		const mine = ownAddresses();
		expect(mine).toContain('127.0.0.1');
		for (const a of mine) expect(leadsToPanel(`${a}:3900`, { port: 3900 })).toBe(true);
	});
});
