import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';

const PERIOD = 30;
const DIGITS = 6;
const WINDOW = 1;

export function generateTotpSecret(): string {
	return new OTPAuth.Secret({ size: 20 }).base32;
}

function totp(secretBase32: string, issuer: string, label: string): OTPAuth.TOTP {
	return new OTPAuth.TOTP({
		issuer,
		label,
		algorithm: 'SHA1',
		digits: DIGITS,
		period: PERIOD,
		secret: OTPAuth.Secret.fromBase32(secretBase32)
	});
}

export function totpUri(secretBase32: string, issuer: string, label: string): string {
	return totp(secretBase32, issuer, label).toString();
}

export function totpQrSvg(uri: string): Promise<string> {
	return QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
}

export function currentCounter(now = Date.now()): number {
	return Math.floor(now / 1000 / PERIOD);
}

/**
 * Check a code within ±1 step. Returns the accepted counter, or null when the code is wrong or its
 * counter is not newer than `lastCounter` (replay).
 */
export function verifyTotp(
	secretBase32: string,
	code: string,
	lastCounter: number | null,
	now = Date.now()
): number | null {
	if (!/^\d{6}$/.test(code)) return null;
	const delta = totp(secretBase32, 'x', 'x').validate({
		token: code,
		window: WINDOW,
		timestamp: now
	});
	if (delta === null) return null;
	const counter = currentCounter(now) + delta;
	if (lastCounter !== null && counter <= lastCounter) return null;
	return counter;
}
