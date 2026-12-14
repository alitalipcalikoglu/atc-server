import * as OTPAuth from 'otpauth';
import { describe, expect, it } from 'vitest';
import { currentCounter, generateTotpSecret, totpQrSvg, totpUri, verifyTotp } from './totp.js';

const NOW = Date.UTC(2026, 11, 14, 12, 0, 10);
const secret = generateTotpSecret();

function codeAt(time: number): string {
	return new OTPAuth.TOTP({
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret)
	}).generate({ timestamp: time });
}

describe('totp', () => {
	it('accepts the current code and returns its counter', () => {
		expect(verifyTotp(secret, codeAt(NOW), null, NOW)).toBe(currentCounter(NOW));
	});

	it('accepts one step either side and rejects two', () => {
		expect(verifyTotp(secret, codeAt(NOW - 30_000), null, NOW)).toBe(currentCounter(NOW) - 1);
		expect(verifyTotp(secret, codeAt(NOW + 30_000), null, NOW)).toBe(currentCounter(NOW) + 1);
		expect(verifyTotp(secret, codeAt(NOW - 60_000), null, NOW)).toBeNull();
		expect(verifyTotp(secret, codeAt(NOW + 60_000), null, NOW)).toBeNull();
	});

	it('rejects replay of an equal or older counter', () => {
		const counter = verifyTotp(secret, codeAt(NOW), null, NOW)!;
		expect(verifyTotp(secret, codeAt(NOW), counter, NOW)).toBeNull();
		expect(verifyTotp(secret, codeAt(NOW - 30_000), counter, NOW)).toBeNull();
		expect(verifyTotp(secret, codeAt(NOW + 30_000), counter, NOW)).toBe(counter + 1);
	});

	it('rejects malformed codes', () => {
		expect(verifyTotp(secret, '12345', null, NOW)).toBeNull();
		expect(verifyTotp(secret, 'abcdef', null, NOW)).toBeNull();
		expect(verifyTotp(secret, '', null, NOW)).toBeNull();
	});

	it('builds an otpauth uri and an inline svg QR', async () => {
		const uri = totpUri(secret, 'ATC Server', 'admin');
		expect(uri).toMatch(/^otpauth:\/\/totp\/ATC%20Server:admin\?/);
		expect(uri).toContain(`secret=${secret}`);
		expect(uri).toContain('issuer=ATC%20Server');
		const svg = await totpQrSvg(uri);
		expect(svg.startsWith('<svg')).toBe(true);
		expect(svg).not.toContain('<script');
	});
});
