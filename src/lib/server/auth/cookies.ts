import type { Cookies } from '@sveltejs/kit';
import { config } from '../config.js';
import { SESSION_COOKIE, sessionCookieName } from './sessions.js';

export function cookieOptions(maxAgeSeconds?: number) {
	return {
		path: '/',
		httpOnly: true,
		sameSite: 'lax' as const,
		secure: config.SESSION_SECURE,
		...(maxAgeSeconds === undefined ? {} : { maxAge: maxAgeSeconds })
	};
}

/**
 * Every cookie of the panel is written and removed here. SvelteKit marks one that names no `secure`
 * as Secure, a removal too: a panel on plain http (SESSION_SECURE=false) then sends a line the
 * browser ignores, and the cookie stays (audit 2026-12-23: the pending sign-in outlived the sign-in
 * and the sign-out). `scripts/dup-check.mjs` refuses `cookies.set` and `cookies.delete` anywhere else.
 */
export function setCookie(
	cookies: Cookies,
	name: string,
	value: string,
	maxAgeSeconds?: number
): void {
	cookies.set(name, value, cookieOptions(maxAgeSeconds));
}

/** One that the page's own script reads before anything is drawn: the language, the theme. */
export function setReadableCookie(
	cookies: Cookies,
	name: string,
	value: string,
	maxAgeSeconds: number
): void {
	cookies.set(name, value, { ...cookieOptions(maxAgeSeconds), httpOnly: false });
}

export function dropCookie(cookies: Cookies, name: string): void {
	cookies.delete(name, cookieOptions());
}

/** Browsers keep a cookie for 400 days at most; every visit renews it. */
const COOKIE_MAX_MS = 400 * 24 * 60 * 60 * 1000;

const sessionCookie = (): string => sessionCookieName(config.SESSION_SECURE);

/**
 * The session token of a request. `old`: it came under the name of before the `__Host-` prefix,
 * which only a session opened before then may still do (the caller checks and moves it).
 */
export function readSessionCookie(cookies: Cookies): { token: string | undefined; old: boolean } {
	const token = cookies.get(sessionCookie());
	if (token || !config.SESSION_SECURE) return { token, old: false };
	const before = cookies.get(SESSION_COOKIE);
	return { token: before, old: before !== undefined };
}

export function setSessionCookie(cookies: Cookies, token: string, expiresAt: Date): void {
	const expires = new Date(Math.min(expiresAt.getTime(), Date.now() + COOKIE_MAX_MS));
	cookies.set(sessionCookie(), token, { ...cookieOptions(), expires });
	// the one under the old name is of no use any more
	if (config.SESSION_SECURE && cookies.get(SESSION_COOKIE) !== undefined)
		dropCookie(cookies, SESSION_COOKIE);
}

export function clearSessionCookie(cookies: Cookies): void {
	dropCookie(cookies, sessionCookie());
	if (config.SESSION_SECURE && cookies.get(SESSION_COOKIE) !== undefined)
		dropCookie(cookies, SESSION_COOKIE);
}
