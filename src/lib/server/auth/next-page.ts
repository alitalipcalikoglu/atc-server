// Where a sign-in returns to: the address that asked for it, if it is a page of the panel.
import { match } from '$app/paths';
import { safeNext } from '#lib/server/security/routes.js';

/** A half-typed or removed address (`/l`) would end the sign-in on a 404, so it becomes the home page. */
export async function nextPage(value: string | null | undefined): Promise<string> {
	const next = safeNext(value);
	const route = await match(next);
	return route?.id.startsWith('/(app)') ? next : '/';
}
