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
	// `//host` would read as another server's address
	let path = deLocalizeHref(pathname.replace(/^\/+/, '/'));
	if (path.length > 1) path = path.replace(/\/+$/, '');
	return path || '/';
}

/** Paths reachable without a session. Everything else requires one. */
export function isPublicPath(pathname: string): boolean {
	const path = normalizePath(pathname);
	return PUBLIC_EXACT.has(path) || PUBLIC_PREFIX.some((p) => path.startsWith(p));
}

/** A request that may change something and that another site made the browser send. */
export function isForeignWrite(request: Request, origin: string): boolean {
	if (/^(GET|HEAD|OPTIONS)$/.test(request.method)) return false;
	const from = request.headers.get('origin');
	return from !== null && from !== origin;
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
