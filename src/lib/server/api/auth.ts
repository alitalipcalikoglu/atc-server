// The REST API's door: a bearer key, never the session cookie. Wrong tokens are limited per
// address, requests per key; the key's name is who the audit log names ("API: <name>").
import { networkOf } from '#lib/server/platform/network.js';
import type { RequestEvent } from '@sveltejs/kit';
import { normalizePath, API_V1 } from '#lib/server/platform/routes.js';
import { apiByKey, apiFailByIp } from '#lib/server/security/ratelimit.js';
import { authenticate } from './keys.js';

/** Paths anyone may read: the description of the API. */
export const API_PUBLIC = new Set([`${API_V1}/openapi.json`]);

const PIECE_OF_LOG = new RegExp(`^${API_V1}/databases/[^/]+/log/[^/]+$`);

export const apiError = (
	status: number,
	error: string,
	extra: Record<string, unknown> = {},
	headers: Record<string, string> = {}
) =>
	new Response(JSON.stringify({ error, ...extra }), {
		status,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
	});

/** null = go on; otherwise the answer. Sets `locals.user` and `locals.apiKey` for a valid key. */
export function apiAuth(event: RequestEvent): Response | null {
	event.locals.user = null;
	event.locals.session = null;
	event.locals.apiKey = null;
	if (API_PUBLIC.has(normalizePath(event.url.pathname)) && event.request.method === 'GET')
		return null;
	const ip = event.getClientAddress();
	// by the /64 on IPv6: one device has all of it
	const from = networkOf(ip);
	const wait = apiFailByIp.blockedFor(from);
	if (wait > 0) return apiError(429, 'too_many_requests', { retryAfter: wait });
	const auth = authenticate(event.request.headers.get('authorization'), ip);
	if (!auth.ok) {
		apiFailByIp.fail(from);
		return apiError(auth.status, auth.error);
	}
	// a copy of a database catches up by thousands of small files, one after the other
	if (!PIECE_OF_LOG.test(normalizePath(event.url.pathname)) || event.request.method !== 'GET') {
		const busy = apiByKey.blockedFor(auth.key.id);
		if (busy > 0) return apiError(429, 'too_many_requests', { retryAfter: busy });
		apiByKey.fail(auth.key.id);
	}
	event.locals.user = {
		// a key of `atc pair` belongs to nobody; it only reads
		id: auth.key.createdBy ?? 0,
		username: `API: ${auth.key.name}`,
		totpEnabled: false,
		// only an administrator makes a key, and a key ends with the role; its scopes bound it
		role: 'admin'
	};
	event.locals.apiKey = { id: auth.key.id, name: auth.key.name, scopes: auth.scopes };
	return null;
}
