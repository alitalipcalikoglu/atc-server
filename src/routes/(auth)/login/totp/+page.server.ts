import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { completeLogin, pendingLogin } from '#lib/server/auth/login.js';
import { verifySecondFactor } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/platform/audit.js';
import { auditGuest } from '#lib/server/platform/audit-guest.js';
import { isBusy } from '#lib/server/platform/busy.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { reserveAll, secondFactorBySession } from '#lib/server/security/ratelimit.js';
import {
	clearSecondFactor,
	countSecondFactor,
	reserveSecondFactor,
	secondFactorWait
} from '#lib/server/security/second-factor-lock.js';
import { nextPage } from '#lib/server/auth/next-page.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ cookies, url }) => {
	if (!pendingLogin(cookies)) redirect(303, localizeHref('/login'));
	return { recovery: url.searchParams.get('mode') === 'recovery' };
};

const schema = z.object({ code: z.string().trim().min(1).max(32) }).strict();

export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress }) => {
		const pending = pendingLogin(cookies);
		if (!pending) redirect(303, localizeHref('/login'));
		const { row, next } = pending;
		const ip = getClientAddress();
		const key = `login:${row.id}`;
		const parsed = await parseForm(request, schema);
		if (!parsed.data) return { fieldError: m.error_required() };
		const wait = Math.max(secondFactorBySession.blockedFor(key), secondFactorWait(row.id));
		if (wait > 0) return { error: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) };
		// a place in both limits while the code is checked: codes sent at once cannot pass them all
		const release = reserveAll([
			() => secondFactorBySession.reserve(key),
			() => reserveSecondFactor(row.id)
		]);
		if (!release) return fail(503, { error: m.auth_busy() });
		try {
			const method = await verifySecondFactor(row, parsed.data.code);
			if (!method) {
				secondFactorBySession.fail(key);
				countSecondFactor(row.id);
				auditGuest(row.username, 'auth.totp.fail', undefined, ip);
				return { error: m.auth_code_invalid() };
			}
			secondFactorBySession.reset(key);
			clearSecondFactor(row.id);
			audit(row.username, 'auth.totp.ok', undefined, { method }, ip);
		} catch (err) {
			// too many hashes at once: the code was not looked at, and nothing is counted
			if (isBusy(err)) return fail(503, { error: err.message });
			throw err;
		} finally {
			release();
		}
		const to = await nextPage(next);
		// the password or two-step sign-in was changed in this moment: from the start
		if (!completeLogin(row, { cookies, request, ip })) redirect(303, localizeHref('/login'));
		redirect(303, to);
	}
};
