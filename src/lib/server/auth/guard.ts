import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { loginPath } from './next-page.js';
import { sudoActive } from './sessions.js';

/** Guard for sensitive actions: a live session (password + TOTP at sign-in) passes; otherwise sign in again. */
export function requireSudo(event: Pick<RequestEvent, 'locals' | 'url'>): void {
	// an API key's scopes were checked before the action ran
	if (event.locals.apiKey || sudoActive(event.locals.session)) return;
	// Drop the SvelteKit action key (`?/name`) so the page can be opened with GET afterwards.
	const params = new URLSearchParams(
		[...event.url.searchParams].filter(([key]) => !key.startsWith('/'))
	);
	const query = params.toString();
	const next = event.url.pathname + (query ? `?${query}` : '');
	redirect(303, loginPath(next));
}

/** API variant: 403 JSON instead of a redirect, for fetch/XHR callers. */
export function requireSudoApi(event: Pick<RequestEvent, 'locals'>): void {
	if (sudoActive(event.locals.session)) return;
	error(403, { message: 'sign-in required' });
}
