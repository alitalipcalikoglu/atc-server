import type { Cookies } from '@sveltejs/kit';
import { config } from '../config.js';
import { SESSION_COOKIE } from './sessions.js';

export function cookieOptions(maxAgeSeconds?: number) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: config.SESSION_SECURE,
		...(maxAgeSeconds === undefined ? {} : { maxAge: maxAgeSeconds })
	};
}

export function setSessionCookie(cookies: Cookies, token: string, expiresAt: Date): void {
	cookies.set(SESSION_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
}

export function clearSessionCookie(cookies: Cookies): void {
	cookies.delete(SESSION_COOKIE, cookieOptions());
}
