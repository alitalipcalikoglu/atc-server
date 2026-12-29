// Form actions of Settings › Account and Security: the admin's name, password, second factor and
// sessions. The rules are in account.ts; here a form is read, said to the log and answered.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { appName } from '#lib/brand.js';
import * as m from '#lib/paraglide/messages.js';
import {
	changePassword,
	disableTotp,
	enableTotp,
	regenerateCodes,
	renameUser,
	type PasswordChange
} from '#lib/server/auth/account.js';
import { PASSKEYS_MAX } from '#lib/passkeys.js';
import { tellAccountChange } from '#lib/server/auth/account-notices.js';
import { addPasskey, passkeyPlace, removePasskey } from '#lib/server/auth/passkeys.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { nameProblemMessage, passwordProblemMessage } from '#lib/server/auth/messages.js';
import {
	describeUserAgent,
	revokeOtherSessions,
	revokeSession,
	setSessionDays
} from '#lib/server/auth/sessions.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { getUserById, type UserRow } from '#lib/server/auth/users.js';
import { audit } from '#lib/server/platform/audit.js';
import { parseForm, type FieldErrors } from '#lib/server/platform/forms.js';
import { generateTotpSecret, totpQrSvg, totpUri } from '#lib/server/security/totp.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { SESSION_DAYS, SESSION_MAX } from '#lib/session-lifetime.js';

const usernameSchema = z.object({ username: z.string().trim().toLowerCase() }).strict();
const passwordSchema = z
	.object({
		current: z.string().max(1024),
		password: z.string().max(1024),
		confirm: z.string().max(1024)
	})
	.strict();
const revokeSchema = z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const emptySchema = z.object({}).strict();
const totpEnableSchema = z
	.object({ secret: z.string().regex(/^[A-Z2-7]{32}$/), code: z.string().trim().min(1).max(16) })
	.strict();

const passkeyAddSchema = z.object({ credential: z.string().max(24_000) }).strict();
const passkeyRemoveSchema = z.object({ id: z.string().max(1400) }).strict();

const totpSetup = async (username: string, secret: string) => ({
	kind: 'totp' as const,
	secret,
	qrSvg: await totpQrSvg(totpUri(secret, appName(getSetting('app_name')), username))
});

const own = (event: RequestEvent): UserRow => getUserById(signedIn(event).id)!;

/** Why a password was not changed, at the field it is about. */
function passwordErrors(no: Exclude<PasswordChange, { ok: true }>): FieldErrors {
	switch (no.why) {
		case 'locked':
			return { _form: m.auth_code_locked({ minutes: no.minutes }) };
		case 'busy':
			return { _form: m.auth_busy() };
		case 'wrong':
			return { current: m.account_current_password_wrong() };
		case 'policy':
			return { password: passwordProblemMessage(no.problem) };
		case 'mismatch':
			return { confirm: m.account_password_mismatch() };
		case 'changed':
			return { _form: m.settings_security_changed() };
	}
}

export const accountActions = {
	changeUsername: async (event: RequestEvent) => {
		const parsed = await parseForm(event.request, usernameSchema);
		if (!parsed.data) return { kind: 'username' as const, fieldErrors: parsed.fieldErrors };
		const { username } = parsed.data;
		const before = signedIn(event);
		if (username !== before.username) {
			const problem = renameUser(before.id, username);
			if (problem)
				return {
					kind: 'username' as const,
					fieldErrors: { username: nameProblemMessage(problem) },
					values: { username }
				};
			audit(
				before.username,
				'account.username.update',
				undefined,
				{ to: username },
				event.getClientAddress()
			);
		}
		return { kind: 'username' as const, saved: true as const, values: { username } };
	},

	changePassword: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, passwordSchema);
		if (!parsed.data) return { kind: 'password' as const, fieldErrors: parsed.fieldErrors };
		const row = own(event);
		const done = await changePassword(row, event.locals.session!.id, parsed.data);
		const log = (action: string) =>
			audit(row.username, action, undefined, undefined, event.getClientAddress());
		if (!done.ok) {
			if (done.why === 'wrong') log('account.password.fail');
			return { kind: 'password' as const, fieldErrors: passwordErrors(done) };
		}
		log('account.password.update');
		tellAccountChange('password', row.username, event.getClientAddress());
		return { kind: 'password' as const, saved: true as const };
	},

	totpBegin: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, emptySchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		const row = own(event);
		if (row.totpEnabled) return { kind: 'totp' as const, error: m.settings_2fa_already_enabled() };
		return { ...(await totpSetup(row.username, generateTotpSecret())), ok: true as const };
	},

	totpEnable: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, totpEnableSchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		const row = own(event);
		if (row.totpEnabled) return { kind: 'totp' as const, error: m.settings_2fa_already_enabled() };
		const { secret, code } = parsed.data;
		const done = await enableTotp(row, secret, code);
		if (!done.ok) {
			if (done.why === 'code')
				return {
					...(await totpSetup(row.username, secret)),
					fieldErrors: { code: m.auth_code_invalid() }
				};
			const error =
				done.why === 'locked'
					? m.auth_code_locked({ minutes: done.minutes })
					: m.settings_security_changed();
			return { kind: 'totp' as const, error };
		}
		// a session somebody opened with the password alone would go on without the code
		revokeOtherSessions(row.id, event.locals.session!.id);
		audit(row.username, 'account.totp.enable', undefined, undefined, event.getClientAddress());
		return {
			kind: 'codes' as const,
			codes: done.codes,
			enabled: true as const,
			ok: true as const
		};
	},

	totpDisable: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, emptySchema);
		if (!parsed.data) return { kind: 'totp' as const, error: m.error_form_invalid() };
		const { id, username } = signedIn(event);
		disableTotp(id);
		audit(username, 'account.totp.disable', undefined, undefined, event.getClientAddress());
		tellAccountChange('twoStepOff', username, event.getClientAddress());
		return { kind: 'totp' as const, disabled: true as const, ok: true as const };
	},

	regenerateCodes: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, emptySchema);
		if (!parsed.data) return { kind: 'codes' as const, error: m.error_form_invalid() };
		const codes = await regenerateCodes(own(event));
		if (!codes) return { kind: 'codes' as const, error: m.settings_security_changed() };
		audit(
			signedIn(event).username,
			'account.recovery_codes.regenerate',
			undefined,
			undefined,
			event.getClientAddress()
		);
		return { kind: 'codes' as const, codes, ok: true as const };
	},

	passkeyAdd: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, passkeyAddSchema);
		const rpId = passkeyPlace(event.request, event.url);
		if (!parsed.data || !rpId) return { kind: 'passkeys' as const, error: m.passkey_failed() };
		const { id, username } = signedIn(event);
		const name = describeUserAgent(event.request.headers.get('user-agent')) ?? rpId;
		const { credential } = parsed.data;
		const { cookies } = event;
		const done = await addPasskey(id, { credential, name }, { cookies, rpId });
		if (!done.ok) {
			const why = {
				refused: m.passkey_failed,
				known: m.passkey_known,
				many: () => m.passkeys_many({ max: PASSKEYS_MAX })
			}[done.why];
			return { kind: 'passkeys' as const, error: why() };
		}
		audit(username, 'account.passkey.add', name, undefined, event.getClientAddress());
		tellAccountChange('passkey', username, event.getClientAddress(), name);
		return { kind: 'passkeys' as const, ok: true as const };
	},

	passkeyRemove: async (event: RequestEvent) => {
		requireSudo(event);
		const parsed = await parseForm(event.request, passkeyRemoveSchema);
		if (!parsed.data) return { kind: 'passkeys' as const, error: m.error_form_invalid() };
		const { id, username } = signedIn(event);
		const name = removePasskey(id, parsed.data.id);
		if (name !== null)
			audit(username, 'account.passkey.remove', name, undefined, event.getClientAddress());
		return { kind: 'passkeys' as const, ok: true as const };
	},

	sessionDays: async (event: RequestEvent) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const days = z.coerce.number().pipe(z.literal(SESSION_DAYS));
		const parsed = await parseForm(request, z.object({ days }).strict());
		if (!parsed.data)
			return { kind: 'sessionDays' as const, ok: false as const, error: m.error_form_invalid() };
		setSessionDays(parsed.data.days);
		const { username } = signedIn({ locals });
		audit(username, 'settings.session_days', 'session_days', parsed.data, getClientAddress());
		return { kind: 'sessionDays' as const, ok: true as const };
	},

	sessionMax: async (event: RequestEvent) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const { min, max } = SESSION_MAX;
		const parsed = await parseForm(
			request,
			z.object({ count: z.coerce.number().int().min(min).max(max) }).strict()
		);
		if (!parsed.data)
			return {
				kind: 'sessionMax' as const,
				ok: false as const,
				error: m.maintenance_range({ min, max })
			};
		setSetting('session_max', parsed.data.count);
		const { username } = signedIn({ locals });
		audit(username, 'settings.session_max', 'session_max', parsed.data, getClientAddress());
		return { kind: 'sessionMax' as const, ok: true as const };
	},

	revokeSession: async (event: RequestEvent) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, revokeSchema);
		if (!parsed.data) return { kind: 'sessions' as const, error: m.error_form_invalid() };
		if (parsed.data.id === locals.session!.id) {
			return { kind: 'sessions' as const, error: m.sessions_cannot_revoke_current() };
		}
		const ok = revokeSession(signedIn({ locals }).id, parsed.data.id);
		if (ok) {
			audit(
				signedIn({ locals }).username,
				'auth.session.revoke',
				parsed.data.id.slice(0, 8),
				undefined,
				getClientAddress()
			);
		}
		return { kind: 'sessions' as const, revoked: 1 };
	},

	revokeOthers: async (event: RequestEvent) => {
		requireSudo(event);
		const { request, locals, getClientAddress } = event;
		const parsed = await parseForm(request, emptySchema);
		if (!parsed.data) return { kind: 'sessions' as const, error: m.error_form_invalid() };
		const count = revokeOtherSessions(signedIn({ locals }).id, locals.session!.id);
		audit(
			signedIn({ locals }).username,
			'auth.session.revoke_others',
			undefined,
			{ count },
			getClientAddress()
		);
		return { kind: 'sessions' as const, revoked: count };
	}
};
