import { building } from '$app/env';
import { sequence, type Handle, type HandleServerError } from '@sveltejs/kit/hooks';
import { log } from '#lib/server/log.js';
import { cookieMaxAge, cookieName, getTextDirection } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { setReadableCookie } from '#lib/server/auth/cookies.js';
import { randomBytes } from 'node:crypto';
import { cspFor, mergeKitScriptSrc } from '#lib/server/security/csp.js';
import { HSTS_SECONDS, leavingHttps } from '#lib/server/panel/panel-domain.js';
import { fixedHeaders, pageCaching } from '#lib/server/security/headers.js';
import { busyError, handleBusy } from '#lib/server/platform/busy.js';
import { reportFailure } from '#lib/server/platform/request-error.js';
import { languageRedirect } from '#lib/server/panel/first-language.js';
import { parseTheme, THEME_COOKIE } from '#lib/server/panel/theme.js';
import { requestWindow } from '#lib/server/platform/self-stats.js';
import { handleChanges } from '#lib/server/platform/new-work.js';
import { handleAuth } from '#lib/server/auth/handle-auth.js';
import { answerSiteAuth } from '#lib/server/sites/site-password.js';
import { SITE_AUTH_PATH } from '../server/site-rule.mjs';
import { onDisk } from '#lib/server/db/durable.js';
import { startPanel, trialStart } from '#lib/server/panel/boot.js';

if (!building) {
	if (process.env.ATC_PREFLIGHT === '1') trialStart();
	else startPanel();
}

// The locale cookie is written here (not by paraglide in the browser) so `secure` follows SESSION_SECURE.
const handleParaglide: Handle = ({ event, resolve }) => {
	const to = languageRedirect(event.request, event.cookies.get(cookieName));
	if (to)
		return new Response(null, {
			status: 307,
			headers: { location: to, vary: 'Accept-Language, Cookie' }
		});
	return paraglideMiddleware(event.request, ({ request, locale }) => {
		if (event.cookies.get(cookieName) !== locale) {
			setReadableCookie(event.cookies, cookieName, locale, cookieMaxAge);
		}
		return resolve(
			{ ...event, request },
			{
				transformPageChunk: ({ html }) =>
					html
						.replace('%paraglide.lang%', locale)
						.replace('%paraglide.dir%', getTextDirection(locale))
			}
		);
	});
};

const PRELOADED_FONT = /\/inter-latin(-ext)?-wght-normal\.[\w-]+\.woff2$/;

const handleThemeAndHeaders: Handle = async ({ event, resolve }) => {
	const theme = parseTheme(event.cookies.get(THEME_COOKIE));
	event.locals.theme = theme;
	const nonce = randomBytes(16).toString('base64');
	const response = await resolve(event, {
		transformPageChunk: ({ html }) =>
			html.replace('%theme.class%', theme === 'dark' ? 'dark' : '').replace('%csp.nonce%', nonce),
		// the text font comes with the page: arriving after the first paint it re-measured tables and
		// moved their rows (Turkish needs the latin-ext file too)
		preload: ({ type, path }) =>
			type === 'js' || type === 'css' || (type === 'font' && PRELOADED_FONT.test(path))
	});
	const headers = response.headers;
	headers.set(
		'Content-Security-Policy',
		mergeKitScriptSrc(cspFor(event.url.host, nonce), headers.get('Content-Security-Policy'))
	);
	const hsts = event.url.protocol === 'https:' ? (leavingHttps() ? 0 : HSTS_SECONDS) : null;
	for (const [name, value] of Object.entries(fixedHeaders(hsts))) headers.set(name, value);
	// `locals.user` was settled by handleAuth, which ran inside `resolve`
	const caching = pageCaching({
		signedIn: Boolean(event.locals.user),
		contentType: headers.get('content-type'),
		cacheControl: headers.get('cache-control')
	});
	if (caching) headers.set('Cache-Control', caching);
	return response;
};

/**
 * Caddy asks here before it serves anything of a site that has a password (site-password.ts). It
 * is no page of the panel and takes no part in anything of it: no session, no language or theme
 * cookie (the answer goes to the visitor of the site as it is), no timing among the panel's pages.
 */
const handleSiteAuth: Handle = ({ event, resolve }) =>
	event.url.pathname === SITE_AUTH_PATH
		? answerSiteAuth(event.request, event.getClientAddress())
		: resolve(event);

/** Times every page and REST API answer for the Server page (streams are left out). */
const handleTiming: Handle = async ({ event, resolve }) => {
	const t = performance.now();
	const response = await resolve(event);
	requestWindow(event.url.pathname, response.headers.get('content-type'))?.add(
		performance.now() - t
	);
	return response;
};

/** What a request changed (a setting, a user, an ended session) is on the disk before it is confirmed. */
const handleDurable: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	if (!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method)) await onDisk();
	return response;
};

export const handle: Handle = sequence(
	handleSiteAuth,
	handleTiming,
	handleDurable,
	handleBusy,
	handleParaglide,
	handleThemeAndHeaders,
	handleAuth,
	handleChanges
);

/** A page read the browser gave up on fails on purpose: nothing to log. Other crashes are logged. */
export const handleError: HandleServerError = (caught) => {
	if (caught.kind !== 'unknown' || caught.event.request.signal.aborted) return;
	// not a crash: the user is told to try again in a moment, the answer becomes a 503 (handleBusy)
	const busy = busyError(caught.error, caught.event);
	if (busy) return busy;
	return reportFailure(caught.error, caught.event, log);
};
