import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { completeLogin, LOGIN_COOKIE } from '#lib/server/auth/login.js';
import { getUserById, verifySecondFactor } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { secondFactorBySession } from '#lib/server/security/ratelimit.js';
import {
	clearSecondFactor,
	countSecondFactor,
	secondFactorWait
} from '#lib/server/security/second-factor-lock.js';
import { nextPage } from '#lib/server/auth/next-page.js';
import { verifyPayload } from '#lib/server/security/signed-cookie.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

interface LoginState extends Record<string, unknown> {
	uid: number;
	next: string;
}

function readState(cookie: string | undefined): LoginState | null {
	const state = verifyPayload<LoginState>('login', cookie);
	return state && typeof state.uid === 'number' ? state : null;
}

export const load: PageServerLoad = ({ cookies, url }) => {
	if (!readState(cookies.get(LOGIN_COOKIE))) redirect(303, localizeHref('/login'));
	return { recovery: url.searchParams.get('mode') === 'recovery' };
};

const schema = z.object({ code: z.string().trim().min(1).max(32) }).strict();

export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress }) => {
		const state = readState(cookies.get(LOGIN_COOKIE));
		if (!state) redirect(303, localizeHref('/login'));
		const row = getUserById(state.uid);
		if (!row) redirect(303, localizeHref('/login'));
		const ip = getClientAddress();
		const key = `login:${row.id}`;
		const parsed = await parseForm(request, schema);
		if (!parsed.data) return { fieldError: m.error_required() };
		// looked at and counted in one go, before the code is checked: requests sent at once would
		// all have passed the limit before the first of them was counted. A right code clears it
		const wait = Math.max(secondFactorBySession.blockedFor(key), secondFactorWait(row.id));
		if (wait > 0) return { error: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) };
		secondFactorBySession.fail(key);
		countSecondFactor(row.id);
		const method = await verifySecondFactor(row, parsed.data.code);
		if (!method) {
			audit(row.username, 'auth.totp.fail', undefined, undefined, ip);
			return { error: m.auth_code_invalid() };
		}
		secondFactorBySession.reset(key);
		clearSecondFactor(row.id);
		audit(row.username, 'auth.totp.ok', undefined, { method }, ip);
		completeLogin(row, { cookies, request, ip });
		redirect(303, await nextPage(state.next));
	}
};
