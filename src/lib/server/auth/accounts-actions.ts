// Form actions of Settings › Users. The rules are in accounts.ts; here a form is read, a refusal gets
// its words, and what was done goes to the audit log and to the other administrators.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { inviteLink } from '#lib/accounts.js';
import { ROLES } from '#lib/access.js';
import * as m from '#lib/paraglide/messages.js';
import {
	ACCOUNTS_MAX,
	deleteAccount,
	endSessionsOf,
	invite,
	setRole,
	withdrawInvite
} from '#lib/server/auth/accounts.js';
import { tellAccountChange } from '#lib/server/auth/account-notices.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { nameProblemMessage } from '#lib/server/auth/messages.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm } from '#lib/server/platform/forms.js';

const inviteForm = z
	.object({ username: z.string().trim().toLowerCase().max(64), role: z.enum(ROLES) })
	.strict();
const id = z.coerce.number().int().positive();
const accountForm = z.object({ id }).strict();
const roleForm = z.object({ id, role: z.enum(ROLES) }).strict();
const withdrawForm = z.object({ id: z.uuid() }).strict();

const say = (event: RequestEvent, what: string, target: string, detail?: Record<string, unknown>) =>
	audit(signedIn(event).username, `account.${what}`, target, detail, event.getClientAddress());

const why = {
	gone: m.users_error_gone,
	self: m.users_error_self,
	forbidden: m.access_closed
};

async function inviteAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, inviteForm);
	if (!p.data) return invalid('userInvite', m.error_form_invalid(), p.fieldErrors);
	const { username, role } = p.data;
	const by = signedIn(event);
	const done = invite(by.id, { username, role });
	if (!done.ok) {
		if (done.why === 'full')
			return invalid('userInvite', m.users_error_full({ max: ACCOUNTS_MAX }));
		if (done.why === 'forbidden') return invalid('userInvite', m.access_closed());
		const text = nameProblemMessage(done.why);
		return invalid('userInvite', text, { username: text });
	}
	say(event, 'invite', username, { role });
	tellAccountChange('invited', by.username, event.getClientAddress(), username);
	return {
		kind: 'userInvite',
		ok: true,
		username,
		link: inviteLink(event.url.origin, username, done.token)
	};
}

async function withdrawAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, withdrawForm);
	const username = p.data && withdrawInvite(p.data.id);
	if (!username) return invalid('userWithdraw', m.users_error_invite_gone());
	say(event, 'invite.withdraw', username);
	return { kind: 'userWithdraw', ok: true };
}

async function roleAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, roleForm);
	if (!p.data) return invalid('userRole', m.error_form_invalid(), p.fieldErrors);
	const done = setRole(signedIn(event).id, p.data.id, p.data.role);
	if (!done.ok) return invalid('userRole', why[done.why]());
	say(event, 'role', done.username, { role: p.data.role });
	tellAccountChange(p.data.role, signedIn(event).username, event.getClientAddress(), done.username);
	return { kind: 'userRole', ok: true };
}

/** An action whose form names nothing but the account. */
const onAccount =
	(kind: string, audited: string, work: typeof deleteAccount) =>
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const p = await parseForm(event.request, accountForm);
		if (!p.data) return invalid(kind, m.error_form_invalid());
		const done = work(signedIn(event).id, p.data.id);
		if (!done.ok) return invalid(kind, why[done.why]());
		say(event, audited, done.username);
		if (work === deleteAccount)
			tellAccountChange(
				'deleted',
				signedIn(event).username,
				event.getClientAddress(),
				done.username
			);
		return { kind, ok: true };
	};

export const usersActions = {
	userInvite: inviteAction,
	userWithdraw: withdrawAction,
	userRole: roleAction,
	userSessions: onAccount('userSessions', 'sessions.end', endSessionsOf),
	userDelete: onAccount('userDelete', 'delete', deleteAccount)
};
