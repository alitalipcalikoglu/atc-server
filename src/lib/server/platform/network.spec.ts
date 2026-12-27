import { describe, expect, it } from 'vitest';
import { networkOf, sameNetwork } from '#lib/server/platform/network.js';

describe('networkOf', () => {
	it('is the address itself for IPv4, however it is written', () => {
		expect(networkOf('203.0.113.7')).toBe('203.0.113.7');
		expect(networkOf(' ::ffff:203.0.113.7 ')).toBe('203.0.113.7');
		expect(networkOf('::FFFF:203.0.113.7')).toBe('203.0.113.7');
	});
	// regression: limits counted by the full address, of which one device has 2^64
	it('is the /64 for IPv6, whichever way the address is written', () => {
		const net = '2001:db8:1:2::/64';
		for (const ip of [
			'2001:db8:1:2::1',
			'2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd',
			'2001:db8:1:2:ffff:ffff:ffff:ffff',
			'2001:db8:1:2::203.0.113.7',
			'2001:db8:1:2::1%eth0'
		])
			expect(networkOf(ip), ip).toBe(net);
		expect(networkOf('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
		expect(networkOf('::1')).toBe('0:0:0:0::/64');
		expect(networkOf('2001:db8::')).toBe('2001:db8:0:0::/64');
		expect(networkOf('fe80::1:2:3:4')).toBe('fe80:0:0:0::/64');
		expect(networkOf('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
	});
	it('leaves what is no address as it is', () => {
		expect(networkOf('unknown')).toBe('unknown');
		expect(networkOf('')).toBe('');
	});
});

describe('sameNetwork', () => {
	it('holds for the same IPv4 address and the same /64, and for nothing else', () => {
		expect(sameNetwork('203.0.113.7', '::ffff:203.0.113.7')).toBe(true);
		expect(sameNetwork('203.0.113.7', '203.0.113.8')).toBe(false);
		expect(sameNetwork('2001:db8:1:2::1', '2001:db8:1:2:9:9:9:9')).toBe(true);
		expect(sameNetwork('2001:db8:1:2::1', '2001:db8:1:3::1')).toBe(false);
		expect(sameNetwork('203.0.113.7', '2001:db8:1:2::1')).toBe(false);
		// what is no address is nowhere, also not where another thing that is no address is
		expect(sameNetwork('unknown', 'unknown')).toBe(false);
		expect(sameNetwork('', '')).toBe(false);
	});
});
