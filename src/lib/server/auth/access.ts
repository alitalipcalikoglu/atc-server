// Asks the list of src/lib/access.ts for each request of a read-only account, before its page or its
// endpoint runs: neither has to remember that such accounts exist.
import type { RequestEvent } from '@sveltejs/kit';
import { ruleOf } from '#lib/access.js';
import { verdictOf } from '#lib/page-rule.js';
import type { SessionUser } from './sessions.js';

export type Answer = { ok: true } | { ok: false; to?: string };

/** The form action a post names, read as SvelteKit reads it: the first key with a slash before it. */
export function actionOf(query: URLSearchParams): string {
	for (const key of query.keys()) if (key.startsWith('/')) return key.slice(1);
	return 'default';
}

const READS = ['GET', 'HEAD'];
type Asked = Pick<RequestEvent, 'request' | 'url' | 'route'>;

/** `to`: the same page at a tab the account may open. */
export function allowed(user: Pick<SessionUser, 'role'>, { request, url, route }: Asked): Answer {
	if (user.role === 'admin') return { ok: true };
	// an address nothing answers to: "not found", as for everybody
	if (route.id === null) return { ok: true };
	const rule = ruleOf(route.id);
	if (rule === 'open') return { ok: true };
	if (rule === 'admin') return { ok: false };
	if (!READS.includes(request.method)) {
		if (route.id.startsWith('/api/')) return { ok: rule.writes?.includes(request.method) === true };
		if (request.method !== 'POST' || !rule.actions?.includes(actionOf(url.searchParams)))
			return { ok: false };
		// asked as the page itself asks: only the action answers. By this header alone SvelteKit
		// decides whether it draws the page after the action, with all that its tab holds.
		if (request.headers.get('accept') === 'application/json') return { ok: true };
	}
	const verdict = verdictOf(rule, url.searchParams);
	if (verdict.ok) return { ok: true };
	if (!('tab' in verdict) || !READS.includes(request.method)) return { ok: false };
	const query = new URLSearchParams(url.searchParams);
	query.set('tab', verdict.tab);
	return { ok: false, to: `${url.pathname}?${query}` };
}

/** Whether who asks may change things: what only an administrator sees stays out of the answer. */
export const mayChange = ({ locals }: Pick<RequestEvent, 'locals'>): boolean =>
	locals.user?.role === 'admin';
