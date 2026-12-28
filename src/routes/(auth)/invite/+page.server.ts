// Where the link of an invitation leads: whoever holds it chooses the password of the new account and
// is signed in. The token stands after `#` in the link, so it comes here with the form alone.
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import { acceptInvite } from '#lib/server/auth/accounts.js';
import { setSessionCookie } from '#lib/server/auth/cookies.js';
import { passwordProblemMessage } from '#lib/server/auth/messages.js';
import { createSession } from '#lib/server/auth/sessions.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { networkOf } from '#lib/server/platform/network.js';
import { inviteByIp } from '#lib/server/security/ratelimit.js';
import type { Actions } from './$types';

const accept = z
	.object({
		token: z.string().max(100),
		// the browser's password manager takes the name from the form; who it is says the token
		username: z.string().max(64),
		password: z.string().max(1024),
		confirm: z.string().max(1024)
	})
	.strict();

export const actions: Actions = {
	default: async ({
		request,
		cookies,
		getClientAddress
	}): Promise<{ fieldErrors: Record<string, string> }> => {
		const ip = getClientAddress();
		const from = networkOf(ip);
		const wait = inviteByIp.blockedFor(from);
		if (wait > 0)
			return { fieldErrors: { _form: m.auth_code_locked({ minutes: Math.ceil(wait / 60) }) } };
		const parsed = await parseForm(request, accept);
		if (!parsed.data) return { fieldErrors: { _form: m.error_form_invalid() } };
		const done = await acceptInvite(parsed.data.token, parsed.data);
		if (!done.ok)
			switch (done.why) {
				case 'gone':
					inviteByIp.fail(from);
					return { fieldErrors: { _form: m.invite_gone() } };
				case 'taken':
					return { fieldErrors: { _form: m.account_username_taken() } };
				case 'mismatch':
					return { fieldErrors: { confirm: m.account_password_mismatch() } };
				case 'policy':
					return { fieldErrors: { password: passwordProblemMessage(done.problem) } };
			}
		const made = createSession(done.id, {
			ip,
			userAgent: request.headers.get('user-agent') ?? undefined
		});
		setSessionCookie(cookies, made.token, made.expiresAt);
		audit(done.username, 'account.invite.accept', undefined, { role: done.role }, ip);
		redirect(303, localizeHref('/'));
	}
};
