import { describe, expect, it } from 'vitest';
import { forwardedAddress, withClientAddress } from '../../../server/client-address.mjs';

describe('client address behind Caddy', () => {
	// regression: every visitor was 127.0.0.1 (Caddy), so "Benim IP'mi ekle" offered the server
	it('keeps the address Caddy sends and fills a missing one from the socket', () => {
		expect(withClientAddress({ 'x-forwarded-for': '203.0.113.7' }, '127.0.0.1')).toEqual({
			'x-forwarded-for': '203.0.113.7'
		});
		expect(withClientAddress({}, '127.0.0.1')).toEqual({ 'x-forwarded-for': '127.0.0.1' });
	});
	it('passes the visitor on when the panel asks itself for a terminal', () => {
		expect(forwardedAddress({ 'x-forwarded-for': '203.0.113.7' }, '127.0.0.1')).toBe('203.0.113.7');
		expect(forwardedAddress({}, '127.0.0.1')).toBe('127.0.0.1');
	});
});
