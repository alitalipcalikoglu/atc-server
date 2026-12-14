import { describe, expect, it } from 'vitest';
import {
	canRevokeSudo,
	isAddressOrCidr,
	isIpAddress,
	validPortSpec,
	wouldLockOut
} from './security.js';

describe('port specs', () => {
	it('accepts single ports, lists and ranges', () => {
		for (const ok of ['80', '80,443', '6000:6100', '22,80:90,443'])
			expect(validPortSpec(ok)).toBe(true);
	});
	it('rejects zero, overflow, descending ranges and junk', () => {
		for (const bad of ['0', '65536', '90:80', '80;ls', '', 'a', '80,'])
			expect(validPortSpec(bad)).toBe(false);
	});
});

describe('addresses', () => {
	it('validates IPv4 and IPv6', () => {
		expect(isIpAddress('203.0.113.7')).toBe(true);
		expect(isIpAddress('2001:db8::1')).toBe(true);
		expect(isIpAddress('::1')).toBe(true);
		expect(isIpAddress('::ffff:1.2.3.4')).toBe(true);
		expect(isIpAddress('256.1.1.1')).toBe(false);
		expect(isIpAddress('1.2.3')).toBe(false);
		expect(isIpAddress('1::2::3')).toBe(false);
		expect(isIpAddress('hello')).toBe(false);
	});
	it('validates CIDR suffixes by family', () => {
		expect(isAddressOrCidr('10.0.0.0/8')).toBe(true);
		expect(isAddressOrCidr('10.0.0.0/33')).toBe(false);
		expect(isAddressOrCidr('2001:db8::/64')).toBe(true);
		expect(isAddressOrCidr('2001:db8::/129')).toBe(false);
		expect(isAddressOrCidr('1.2.3.4/8/8')).toBe(false);
	});
});

describe('guards', () => {
	const users = [
		{ name: 'root', sudo: true },
		{ name: 'atc', sudo: true },
		{ name: 'deploy', sudo: false }
	];
	it('keeps root and the last sudo user', () => {
		expect(canRevokeSudo(users, 'root')).toBe(false);
		expect(canRevokeSudo(users, 'atc')).toBe(false);
		expect(canRevokeSudo([...users, { name: 'ops', sudo: true }], 'atc')).toBe(true);
	});
	it('detects a lockout only when password login is off', () => {
		expect(wouldLockOut(true, ['atc'], 'atc')).toBe(false);
		expect(wouldLockOut(false, ['atc'], 'atc')).toBe(true);
		expect(wouldLockOut(false, ['atc', 'ops'], 'atc')).toBe(false);
	});
});
