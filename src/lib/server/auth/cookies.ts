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

/** Browsers keep a cookie for 400 days at most; every visit renews it. */
const COOKIE_MAX_MS = 400 * 24 * 60 * 60 * 1000;

export function setSessionCookie(cookies: Cookies, token: string, expiresAt: Date): void {
	const expires = new Date(Math.min(expiresAt.getTime(), Date.now() + COOKIE_MAX_MS));
	cookies.set(SESSION_COOKIE, token, { ...cookieOptions(), expires });
}

export function clearSessionCookie(cookies: Cookies): void {
	cookies.delete(SESSION_COOKIE, cookieOptions());
}
