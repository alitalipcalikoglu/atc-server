import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

function mac(payload: string, key: string, purpose: string): string {
	return createHmac('sha256', Buffer.from(key, 'base64'))
		.update(`${purpose}.${payload}`)
		.digest('base64url');
}

/** `<base64url json>.<hmac>`; the payload carries its own expiry (`exp`, epoch ms). */
export function signPayload(
	purpose: string,
	data: Record<string, unknown>,
	ttlMs: number,
	key: string = config.APP_KEY,
	now = Date.now()
): string {
	const payload = Buffer.from(JSON.stringify({ ...data, exp: now + ttlMs })).toString('base64url');
	return `${payload}.${mac(payload, key, purpose)}`;
}

export function verifyPayload<T extends Record<string, unknown>>(
	purpose: string,
	value: string | undefined,
	key: string = config.APP_KEY,
	now = Date.now()
): T | null {
	if (!value) return null;
	const [payload, sig, extra] = value.split('.');
	if (!payload || !sig || extra !== undefined) return null;
	const expected = Buffer.from(mac(payload, key, purpose));
	const given = Buffer.from(sig);
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
	try {
		const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T & {
			exp?: unknown;
		};
		if (typeof data.exp !== 'number' || data.exp < now) return null;
		return data;
	} catch {
		return null;
	}
}
