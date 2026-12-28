// Who asks: every request of the panel passes here before its page or endpoint. A signed-in one goes on,
// another is sent to the sign-in page or the wizard, or refused.
import { building } from '$app/env';
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { asOrigin, asPageRead } from '#lib/server/platform/page-read.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import {
	knewOldName,
	openedElsewhere,
	sessionsOpen,
	validateSession
} from '#lib/server/auth/sessions.js';
import {
	clearSessionCookie,
	readSessionCookie,
	setSessionCookie
} from '#lib/server/auth/cookies.js';
import { isSetupDone } from '#lib/server/auth/users.js';
import { config } from '#lib/server/config.js';
import {
	isForeignWrite,
	isGuestOnlyPath,
	isApiV1Path,
	isPublicPath,
	normalizePath
} from '#lib/server/platform/routes.js';
import { sessionRounds, whileWatched } from '#lib/server/platform/sse.js';
import { loginPath } from '#lib/server/auth/next-page.js';
import { apiAuth } from '#lib/server/api/auth.js';
import { allowed } from '#lib/server/auth/access.js';
import * as m from '#lib/paraglide/messages.js';

/** The sign-ins that have an event stream open: asked about together (sse.ts). */
const openStreams = sessionRounds((ids) => sessionsOpen(ids));

/**
 * A form that the page itself sends follows no redirect: it reads the answer as its own kind of
 * JSON. Sent to the sign-in page with a plain one, a click after the session had ended said that
 * the request could not be sent.
 */
function redirectTo(location: string, request?: Request): Response {
	if (request?.method === 'POST' && request.headers.has('x-sveltekit-action'))
		return new Response(JSON.stringify({ type: 'redirect', status: 303, location }), {
			headers: { 'content-type': 'application/json', 'Cache-Control': 'no-store' }
		});
	return new Response(null, { status: 303, headers: { location, 'Cache-Control': 'no-store' } });
}

/**
 * A read-only account asked for what only administrators reach. A page leads home, which says why;
 * whatever a script asked gets an answer it can read.
 */
function closed(event: RequestEvent): Response {
	const { request } = event;
	const message = m.access_closed();
	const answer = (body: object, status: number) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json', 'Cache-Control': 'no-store' }
		});
	if (normalizePath(event.url.pathname).startsWith('/api/'))
		return answer({ error: 'forbidden', message }, 403);
	if (request.method === 'GET') return redirectTo(`${localizeHref('/')}?closed=1`);
	if (request.headers.has('x-sveltekit-action'))
		return answer({ type: 'error', status: 403, error: { message } }, 200);
	return answer({ error: 'forbidden', message }, 403);
}

export const handleAuth: Handle = async ({ event, resolve }) => {
	if (isApiV1Path(event.url.pathname)) return apiAuth(event) ?? resolve(event);
	// SvelteKit checks form posts only; a JSON body is refused here too
	if (isForeignWrite(event.request, event.url.origin, config.SESSION_SECURE))
		return new Response(JSON.stringify({ message: 'Cross-site request refused' }), {
			status: 403,
			headers: { 'content-type': 'application/json' }
		});
	const { token, old } = readSessionCookie(event.cookies);
	const { pathname } = event.url;
	// what server/index.mjs asks for an open terminal; its answer does not reach the browser's cookies
	const own = normalizePath(pathname).startsWith('/api/terminal/');
	// over plain http a session counts only where it was opened (sessions.ts)
	const boundTo = config.SESSION_SECURE || building ? undefined : event.getClientAddress();
	const valid = building ? null : validateSession(token, undefined, undefined, !own, boundTo);
	// under the name of before the `__Host-` prefix only a session of before then is taken
	const found = valid && old && !knewOldName(valid.session.createdAt) ? null : valid;
	event.locals.user = found?.user ?? null;
	event.locals.session = found?.session ?? null;
	// the session is open, only not from here: its cookie stays, for the address it was opened at
	const elsewhere = !found && boundTo !== undefined && openedElsewhere(token, boundTo);
	if (token && !found && !elsewhere) clearSessionCookie(event.cookies);
	if (token && found && (found.touched || old))
		setSessionCookie(event.cookies, token, new Date(found.session.expiresAt));

	if (!found && !isPublicPath(pathname)) {
		if (normalizePath(pathname).startsWith('/api/')) {
			return new Response(JSON.stringify({ error: 'unauthorized' }), {
				status: 401,
				headers: { 'content-type': 'application/json' }
			});
		}
		// Before the first user exists everything leads to the wizard.
		if (!isSetupDone()) return redirectTo(localizeHref('/setup'));
		const fromPage = event.request.headers.has('x-sveltekit-action');
		const next =
			event.request.method === 'GET' ? pathname + event.url.search : fromPage ? pathname : '/';
		return redirectTo(loginPath(next, elsewhere), event.request);
	}
	if (found && isGuestOnlyPath(pathname)) return redirectTo(localizeHref('/'));
	if (found) {
		const may = allowed(found.user, event);
		if (!may.ok) return may.to ? redirectTo(may.to) : closed(event);
	}
	// page data the browser asks for while moving between pages: given up, its work stops too
	const run = () =>
		event.isDataRequest && event.request.method === 'GET'
			? asPageRead(event.request.signal, () => resolve(event))
			: resolve(event);
	const response = await (found ? asOrigin(found.session.id, run) : run());
	if (!found || !response.body) return response;
	if (!response.headers.get('content-type')?.startsWith('text/event-stream')) return response;
	const { id } = found.session;
	return new Response(
		whileWatched(response.body, (end) => openStreams.watch(id, end)),
		response
	);
};
