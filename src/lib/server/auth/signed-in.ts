import { error } from '@sveltejs/kit';
import type { SessionUser } from './sessions.js';

/**
 * Who sent this request. The hook lets nobody without a session past it; a route it would ever miss
 * answers 401 here, instead of acting for nobody.
 */
export function signedIn({ locals }: { locals: App.Locals }): SessionUser {
	if (!locals.user) error(401);
	return locals.user;
}
