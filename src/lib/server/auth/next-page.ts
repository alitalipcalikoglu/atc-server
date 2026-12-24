// Where a sign-in returns to: the address that asked for it, if it is a page of the panel.
import { localizeHref } from '#lib/paraglide/runtime.js';
import { match } from '$app/paths';
import { safeNext } from '#lib/server/security/routes.js';

/** A half-typed or removed address (`/l`) would end the sign-in on a 404, so it becomes the home page. */
export async function nextPage(value: string | null | undefined): Promise<string> {
	const next = safeNext(value);
	const route = await match(next);
	return route?.id.startsWith('/(app)') ? next : '/';
}

/** The sign-in page; it remembers where to return, except for the home page, where everyone lands. */
export function loginPath(next: string, moved = false): string {
	const login = localizeHref('/login');
	const query = [
		...(next === localizeHref('/') || next === '/' ? [] : [`next=${encodeURIComponent(next)}`]),
		// the session was opened at another address (a panel on plain http keeps it there)
		...(moved ? ['moved=1'] : [])
	];
	return query.length ? `${login}?${query.join('&')}` : login;
}
