import { deLocalizeHref } from '#lib/paraglide/runtime.js';

/** Calls from push services: signed with a per-target secret, never sent with a session cookie. */
const HOOKS_PREFIX = '/hooks/';

const PUBLIC_EXACT = new Set([
	'/login',
	'/login/totp',
	'/setup',
	'/theme',
	'/api/health',
	'/robots.txt',
	'/manifest.webmanifest',
	'/offline',
	'/service-worker.js'
]);
const PUBLIC_PREFIX = ['/_app/', '/favicon', '/icons/', '/offline/', HOOKS_PREFIX];

/** The REST API: a bearer key instead of the session cookie, so no cross-site form can ride on it. */
export const API_V1 = '/api/v1';
export const isApiV1Path = (pathname: string): boolean => {
	const path = normalizePath(pathname);
	return path === API_V1 || path.startsWith(`${API_V1}/`);
};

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

/** A body a browser sends to another site without asking it first (no CORS preflight). */
function isSimpleBody(request: Request): boolean {
	const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
	return (
		!type ||
		type === 'application/x-www-form-urlencoded' ||
		type === 'multipart/form-data' ||
		type === 'text/plain' ||
		type === 'text/ping'
	);
}

/**
 * A request that may change something and that another site made the browser send. This replaces
 * SvelteKit's own check (`csrf.trustedOrigins: ['*']` in vite.config.ts), which compares the
 * browser's address with ORIGIN character by character: a panel reached as https:// through a
 * proxy (Cloudflare) while ORIGIN says http:// could not be signed in to. Here the same host is
 * enough; another site never sends the panel's host as its origin. A form post without any origin
 * is refused, as SvelteKit did.
 */
export function isForeignWrite(request: Request, origin: string): boolean {
	if (/^(GET|HEAD|OPTIONS)$/.test(request.method)) return false;
	// a signed webhook and an API call carry no cookie a forged request could ride on
	if (isApiV1Path(new URL(request.url).pathname)) return false;
	if (normalizePath(new URL(request.url).pathname).startsWith(HOOKS_PREFIX)) return false;
	const from = request.headers.get('origin');
	if (from === null) return isSimpleBody(request);
	if (from === origin) return false;
	const host = request.headers.get('host');
	if (!host) return true;
	try {
		const url = new URL(from);
		return !/^https?:$/.test(url.protocol) || url.host !== host.toLowerCase();
	} catch {
		return true;
	}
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
