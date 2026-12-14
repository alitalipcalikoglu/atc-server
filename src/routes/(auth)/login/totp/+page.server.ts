import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { clearSessionCookie, setSessionCookie } from '#lib/server/auth/cookies.js';
import { LOGIN_COOKIE } from '#lib/server/auth/login.js';
import { createSession } from '#lib/server/auth/sessions.js';
import { getUserById, verifySecondFactor } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { secondFactorBySession } from '#lib/server/security/ratelimit.js';
import { safeNext } from '#lib/server/security/routes.js';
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
		const wait = secondFactorBySession.blockedFor(key);
		if (wait > 0) return { error: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) };

		const parsed = await parseForm(request, schema);
		if (!parsed.data) return { fieldError: m.error_required() };
		const method = await verifySecondFactor(row, parsed.data.code);
		if (!method) {
			secondFactorBySession.fail(key);
			audit(row.username, 'auth.totp.fail', undefined, undefined, ip);
			return { error: m.auth_code_invalid() };
		}
		secondFactorBySession.reset(key);
		const created = createSession(row.id, {
			ip,
			userAgent: request.headers.get('user-agent') ?? undefined
		});
		clearSessionCookie(cookies);
		setSessionCookie(cookies, created.token, created.expiresAt);
		cookies.delete(LOGIN_COOKIE, { path: '/' });
		audit(row.username, 'auth.totp.ok', undefined, { method }, ip);
		audit(row.username, 'auth.login.ok', undefined, undefined, ip);
		redirect(303, safeNext(state.next));
	}
};
