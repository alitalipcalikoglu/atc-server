import { deLocalizeHref } from '#lib/paraglide/runtime.js';

const PUBLIC_EXACT = new Set([
	'/login',
	'/login/totp',
	'/setup',
	'/theme',
	'/api/health',
	'/robots.txt',
	'/manifest.webmanifest',
	'/service-worker.js'
]);
const PUBLIC_PREFIX = ['/_app/', '/favicon', '/icons/'];

/** Path without locale prefix and trailing slash. */
export function normalizePath(pathname: string): string {
	let path = deLocalizeHref(pathname);
	if (path.length > 1) path = path.replace(/\/+$/, '');
	return path || '/';
}

/** Paths reachable without a session. Everything else requires one. */
export function isPublicPath(pathname: string): boolean {
	const path = normalizePath(pathname);
	return PUBLIC_EXACT.has(path) || PUBLIC_PREFIX.some((p) => path.startsWith(p));
}

/** Pages a signed-in user is sent away from. */
export function isGuestOnlyPath(pathname: string): boolean {
	const path = normalizePath(pathname);
	return path === '/login' || path === '/login/totp' || path === '/setup';
}

/** Same-origin relative path only; anything else becomes the fallback. */
export function safeNext(value: string | null | undefined, fallback = '/'): string {
	if (!value || value.length > 2048) return fallback;
	if (!/^\/(?![/\\])/.test(value) || /[\\\r\n\t]/.test(value)) return fallback;
	return value;
}
