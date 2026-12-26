import { describe, expect, it } from 'vitest';
import {
	DIRECT_HEADER,
	PROXY_HEADER,
	forwardedAddress,
	proxyToken,
	withClientAddress
} from '../../../../server/client-address.mjs';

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

// regression (user report): the panel listens on 127.0.0.1 and believed any X-Forwarded-For, so a
// local process could pose as any address to dodge login limits or fill the audit log with lies
describe('forwarded address only with the proxy token', () => {
	const key = Buffer.alloc(32, 9).toString('base64');
	const token = proxyToken(key)!;

	it('believes the address Caddy vouches for and never passes the token on', () => {
		const h = withClientAddress(
			{ 'x-forwarded-for': '203.0.113.7', [PROXY_HEADER]: token },
			'127.0.0.1',
			token
		);
		expect(h).toEqual({ 'x-forwarded-for': '203.0.113.7' });
	});

	it('gives a request without the token, or with a wrong one, its own socket address', () => {
		expect(withClientAddress({ 'x-forwarded-for': '198.51.100.9' }, '127.0.0.1', token)).toEqual({
			'x-forwarded-for': '127.0.0.1',
			[DIRECT_HEADER]: '1'
		});
		expect(
			withClientAddress(
				{ 'x-forwarded-for': '198.51.100.9', [PROXY_HEADER]: `${token.slice(1)}x` },
				'127.0.0.1',
				token
			)
		).toEqual({ 'x-forwarded-for': '127.0.0.1', [DIRECT_HEADER]: '1' });
		expect(
			withClientAddress(
				{ 'x-forwarded-for': '198.51.100.9', [PROXY_HEADER]: ['a', 'b'] },
				'127.0.0.1',
				token
			)
		).toEqual({ 'x-forwarded-for': '127.0.0.1', [DIRECT_HEADER]: '1' });
	});

	// regression (audit 2026-12-23): "from this machine" was read off the forwarded address
	it('marks only a request that came without Caddy, and never believes the mark of a request', () => {
		const through = withClientAddress(
			{ 'x-forwarded-for': '127.0.0.1', [PROXY_HEADER]: token, [DIRECT_HEADER]: '1' },
			'127.0.0.1',
			token
		);
		expect(through).toEqual({ 'x-forwarded-for': '127.0.0.1' });
		expect(withClientAddress({ [DIRECT_HEADER]: '0' }, '203.0.113.7', token)).toEqual({
			'x-forwarded-for': '203.0.113.7',
			[DIRECT_HEADER]: '1'
		});
	});

	it('is made from APP_KEY: another key gives another token, none without a key', () => {
		expect(proxyToken(Buffer.alloc(32, 1).toString('base64'))).not.toBe(token);
		expect(proxyToken(key)).toBe(token);
		expect(proxyToken(undefined)).toBeNull();
	});
});
