import { redirect } from '@sveltejs/kit';
import { clearSessionCookie } from '#lib/server/auth/cookies.js';
import { deleteSession } from '#lib/server/auth/sessions.js';
import { audit } from '#lib/server/platform/audit.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = () => redirect(303, localizeHref('/'));

export const actions: Actions = {
	default: ({ cookies, locals, getClientAddress }) => {
		if (locals.session && locals.user) {
			deleteSession(locals.session.id);
			audit(locals.user.username, 'auth.logout', undefined, undefined, getClientAddress());
		}
		clearSessionCookie(cookies);
		redirect(303, localizeHref('/login'));
	}
};
