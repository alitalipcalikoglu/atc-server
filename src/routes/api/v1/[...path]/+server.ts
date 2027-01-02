// Dispatches /api/v1/* to the endpoint table; the hook has already checked the key.
import { json, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { scopeAllows } from '#lib/api.js';
import { apiError } from '#lib/server/api/auth.js';
import { Paged, pageOf, readLimited } from '#lib/server/api/http.js';
import { log } from '#lib/server/log.js';
import { errText } from '#lib/server/platform/error-text.js';
import { needNoUpdate } from '#lib/server/platform/new-work.js';
import { FAILURE_STATUS, failureHeaders, failureReason } from '#lib/server/platform/failure.js';
import { ApiFailure, type Endpoint } from './endpoint.js';
import { ENDPOINTS } from './endpoints.js';
import { openApi } from './openapi.js';
import { appName } from '#lib/brand.js';
import { getSetting } from '#lib/server/settings.js';

const BODY_MAX = 64 * 1024;
/** An endpoint that names no parameters of the address takes none. */
const NO_QUERY = z.object({}).strict();

const patterns = ENDPOINTS.map((e) => ({
	e,
	re: new RegExp(`^${e.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`)
}));

function find(
	method: string,
	path: string
): { e: Endpoint; params: Record<string, string> } | 'method' | null {
	let other = false;
	for (const { e, re } of patterns) {
		const m = re.exec(path);
		if (!m) continue;
		if (e.method !== method) {
			other = true;
			continue;
		}
		// SvelteKit has decoded the path already: a second time turns `%25` into an error and `%252F`
		// into a slash inside a name
		return { e, params: { ...m.groups } };
	}
	return other ? 'method' : null;
}

async function readBody(event: RequestEvent): Promise<unknown> {
	const text = await readLimited(event.request, BODY_MAX);
	if (text === null) throw new ApiFailure(413, 'body_too_large');
	if (text.trim() === '') return {};
	try {
		return JSON.parse(text);
	} catch {
		throw new ApiFailure(400, 'invalid_json');
	}
}

async function handle(event: RequestEvent): Promise<Response> {
	const path = `/${event.params.path ?? ''}`.replace(/\/+$/, '') || '/';
	if (event.request.method === 'GET' && path === '/openapi.json')
		return json(openApi(ENDPOINTS, event.url.origin, appName(getSetting('app_name'))), {
			headers: { 'cache-control': 'no-store' }
		});
	const found = find(event.request.method, path);
	if (found === null) return apiError(404, 'not_found');
	if (found === 'method') return apiError(405, 'method_not_allowed');
	const { e, params } = found;
	const key = event.locals.apiKey;
	if (!key) return apiError(401, 'missing_token');
	if (!scopeAllows(key.scopes, e.scope)) return apiError(403, 'scope', { needed: e.scope });
	try {
		// an update restarts the panel: a change begun now would be cut
		if (e.method !== 'GET') needNoUpdate();
		const p = e.params ? e.params.safeParse(params) : { success: true as const, data: {} };
		if (!p.success) return apiError(400, 'invalid_path');
		const q = (e.query ?? NO_QUERY).safeParse(Object.fromEntries(event.url.searchParams));
		if (!q.success) return apiError(400, 'invalid_query');
		let body: Record<string, unknown> = {};
		if (e.method === 'POST') {
			const raw = await readBody(event);
			// an endpoint that names no body takes none: unknown fields were taken in silence while
			// the documentation said they are refused
			const b = (e.body ?? NO_QUERY).safeParse(raw);
			if (!b.success)
				return apiError(400, 'invalid_body', {
					fieldErrors: Object.fromEntries(
						b.error.issues.map((i) => [i.path.join('.') || '_', i.message])
					)
				});
			body = b.data;
		}
		const out = await e.handle({
			event,
			params: p.data as Record<string, string>,
			query: q.data,
			body
		});
		if (out instanceof Response) return out;
		if (e.paged && (Array.isArray(out) || out instanceof Paged)) {
			const page = pageOf(out, q.data as unknown as { limit: number; offset: number }, event.url);
			return json(page.items, { headers: { 'cache-control': 'no-store', ...page.headers } });
		}
		return json(out, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err instanceof ApiFailure)
			return apiError(
				err.status,
				err.error,
				{
					...(err.fieldErrors && { fieldErrors: err.fieldErrors }),
					...(err.reason && { reason: err.reason })
				},
				err.headers
			);
		// busy, in the way of a running job, an agent that is down: said with their own status
		const reason = failureReason(err);
		if (reason)
			return apiError(
				FAILURE_STATUS[reason],
				reason === 'not_found' ? 'not_found' : errText(err),
				{ reason },
				failureHeaders(reason)
			);
		log.error({ err, path, key: key.name }, 'api request failed');
		return apiError(500, 'internal_error');
	}
}

export const GET = handle;
export const POST = handle;
