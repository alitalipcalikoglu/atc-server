import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { grantSudo } from '#lib/server/auth/sessions.js';
import { getUserById, verifySecondFactor } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/audit.js';
import { parseForm } from '#lib/server/forms.js';
import { secondFactorBySession } from '#lib/server/security/ratelimit.js';
import { safeNext } from '#lib/server/security/routes.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => ({
	next: safeNext(url.searchParams.get('next'), localizeHref('/settings')),
	recovery: url.searchParams.get('mode') === 'recovery'
});

const schema = z
	.object({ code: z.string().trim().min(1).max(32), next: z.string().max(2048).optional() })
	.strict();

export const actions: Actions = {
	default: async ({ request, locals, getClientAddress }) => {
		const ip = getClientAddress();
		const current = locals.session;
		const row = locals.user ? getUserById(locals.user.id) : undefined;
		if (!current || !row) redirect(303, localizeHref('/login'));
		const wait = secondFactorBySession.blockedFor(current.id);
		if (wait > 0) return { error: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) };

		const parsed = await parseForm(request, schema);
		if (!parsed.data) return { fieldError: m.error_required() };
		const method = await verifySecondFactor(row, parsed.data.code);
		if (!method) {
			secondFactorBySession.fail(current.id);
			audit(row.username, 'auth.sudo.fail', undefined, undefined, ip);
			return { error: m.auth_code_invalid() };
		}
		secondFactorBySession.reset(current.id);
		grantSudo(current.id);
		audit(row.username, 'auth.sudo.granted', undefined, { method }, ip);
		redirect(303, safeNext(parsed.data.next, localizeHref('/settings')));
	}
};
