import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { cookieOptions } from '#lib/server/auth/cookies.js';
import {
	attemptPassword,
	completeLogin,
	LOGIN_COOKIE,
	LOGIN_TTL_MS
} from '#lib/server/auth/login.js';
import { getUserByUsername, isSetupDone } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/audit.js';
import { isBusy } from '#lib/server/busy.js';
import { parseForm } from '#lib/server/forms.js';
import { nextPage } from '#lib/server/auth/next-page.js';
import { signPayload } from '#lib/server/security/signed-cookie.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	if (!isSetupDone()) redirect(303, localizeHref('/setup'));
	return { next: await nextPage(url.searchParams.get('next')) };
};

const schema = z
	.object({
		username: z.string().trim().toLowerCase().min(1).max(64),
		password: z.string().min(1).max(256),
		next: z.string().max(2048).optional()
	})
	.strict();

export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress }) => {
		const ip = getClientAddress();
		const parsed = await parseForm(request, schema);
		const generic = {
			error: m.auth_login_failed(),
			values: { username: parsed.values?.username ?? '' }
		};
		if (!parsed.data) return generic;
		const { username, password } = parsed.data;
		let result;
		try {
			result = await attemptPassword(username, password, ip);
		} catch (err) {
			// too many sign-ins at once: not a wrong password, nothing counted against the account
			if (isBusy(err)) return fail(503, { error: err.message, values: { username } });
			throw err;
		}
		if (!result.ok) {
			// a name that is no account is not written down: a password typed into the wrong field
			// would stay readable in the log (review)
			const known = getUserByUsername(username) !== undefined;
			audit(
				known ? username : 'unknown',
				'auth.login.fail',
				undefined,
				{ locked: !!result.lockedFor, known },
				ip
			);
			if (result.lockedFor) {
				return {
					error: m.auth_login_locked({ minutes: Math.ceil(result.lockedFor / 60) }),
					values: { username }
				};
			}
			return { error: m.auth_login_failed(), values: { username } };
		}
		const next = await nextPage(parsed.data.next);
		// two-step verification is optional: without it the password alone signs in
		if (!result.user.totpEnabled) {
			completeLogin(result.user, { cookies, request, ip });
			redirect(303, next);
		}
		cookies.set(
			LOGIN_COOKIE,
			signPayload('login', { uid: result.user.id, next }, LOGIN_TTL_MS),
			cookieOptions(LOGIN_TTL_MS / 1000)
		);
		redirect(303, localizeHref('/login/totp'));
	}
};
