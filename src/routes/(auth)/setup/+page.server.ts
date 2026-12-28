import { error, redirect } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { dropCookie, setCookie, setSessionCookie } from '#lib/server/auth/cookies.js';
import { createSession } from '#lib/server/auth/sessions.js';
import {
	checkSetupToken,
	openSetupState,
	removeSetupToken,
	sealSetupState,
	SETUP_COOKIE,
	SETUP_TTL_MS,
	type SetupState
} from '#lib/server/auth/setup.js';
import { isSetupDone, markSetupDone, USERNAME_RE } from '#lib/server/auth/users.js';
import { config } from '#lib/server/config.js';
import { audit } from '#lib/server/platform/audit.js';
import { auditGuest } from '#lib/server/platform/audit-guest.js';
import { getDb } from '#lib/server/db/index.js';
import { user } from '#lib/server/db/schema.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { checkPasswordPolicy, hashPassword } from '#lib/server/security/password.js';
import { networkOf } from '#lib/server/platform/network.js';
import { setupTokenByIp } from '#lib/server/security/ratelimit.js';
import { passwordProblemMessage } from '#lib/server/auth/messages.js';
import { getRules } from '#lib/server/notify/events.js';
import { setSetting } from '#lib/server/settings.js';
import { getLocale, localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

function guard(): void {
	if (isSetupDone()) error(404, 'Not found');
}

/** The names of this very computer: what goes there crosses no network. */
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

export const load: PageServerLoad = ({ cookies, url }) => {
	guard();
	const state = openSetupState(cookies.get(SETUP_COOKIE));
	// (a tunnel through SSH ends at the panel's own port)
	const plain = url.protocol === 'http:' && !LOCAL.has(url.hostname);
	return {
		step: state?.step ?? 1,
		tunnel: plain ? { host: url.hostname, port: config.PORT } : null
	};
};

function saveState(cookies: import('@sveltejs/kit').Cookies, state: SetupState): void {
	setCookie(cookies, SETUP_COOKIE, sealSetupState(state), SETUP_TTL_MS / 1000);
}

function requireState(
	cookies: import('@sveltejs/kit').Cookies,
	step: SetupState['step']
): SetupState | null {
	const state = openSetupState(cookies.get(SETUP_COOKIE));
	return state?.step === step ? state : null;
}

const tokenSchema = z.object({ token: z.string().trim().min(1).max(200) }).strict();
const accountSchema = z
	.object({
		username: z.string().trim().toLowerCase(),
		password: z.string().max(1024),
		confirm: z.string().max(1024)
	})
	.strict();

interface Result {
	error?: string;
	fieldErrors?: Record<string, string>;
	values?: { username: string };
}

export const actions: Actions = {
	token: async ({ request, cookies, getClientAddress }): Promise<Result> => {
		guard();
		const ip = getClientAddress();
		const wait = setupTokenByIp.blockedFor(networkOf(ip));
		if (wait > 0) return { error: m.setup_token_locked({ minutes: Math.ceil(wait / 60) }) };
		const parsed = await parseForm(request, tokenSchema);
		if (!parsed.data) return { fieldErrors: { token: m.error_required() } };
		if (!checkSetupToken(parsed.data.token)) {
			setupTokenByIp.fail(networkOf(ip));
			auditGuest('setup', 'setup.token.fail', undefined, ip);
			return { fieldErrors: { token: m.setup_token_invalid() } };
		}
		setupTokenByIp.reset(networkOf(ip));
		saveState(cookies, { step: 2 });
		redirect(303, `${localizeHref('/setup')}?step=2`);
	},

	account: async ({ request, cookies, getClientAddress }): Promise<Result> => {
		guard();
		if (!requireState(cookies, 2)) redirect(303, localizeHref('/setup'));
		const parsed = await parseForm(request, accountSchema);
		if (!parsed.data) return { fieldErrors: { _form: m.error_form_invalid() } };
		const { username, password, confirm } = parsed.data;
		const fieldErrors: Record<string, string> = {};
		if (!USERNAME_RE.test(username)) fieldErrors.username = m.account_username_invalid();
		const problem = checkPasswordPolicy(password, username);
		if (problem) fieldErrors.password = passwordProblemMessage(problem);
		else if (password !== confirm) fieldErrors.confirm = m.account_password_mismatch();
		if (Object.keys(fieldErrors).length > 0) return { fieldErrors, values: { username } };
		// two-step verification is optional and set up from Settings › Security after signing in
		const passwordHash = await hashPassword(password);
		const now = new Date().toISOString();
		const db = getDb();
		const userId = db.transaction((tx) => {
			const existing = tx
				.select({ n: sql<number>`count(*)` })
				.from(user)
				.get();
			if ((existing?.n ?? 0) > 0) return null;
			return tx
				.insert(user)
				.values({
					username,
					passwordHash,
					totpSecretEnc: null,
					totpEnabled: false,
					totpLastCounter: null,
					recoveryCodes: null,
					createdAt: now,
					updatedAt: now
				})
				.returning({ id: user.id })
				.get().id;
		});
		if (userId === null) error(404, 'Not found');
		markSetupDone();
		// what the channels send later speaks the language the panel was set up in
		setSetting('notify_rules', { ...getRules(), language: getLocale() });
		removeSetupToken();
		const ip = getClientAddress();
		const created = createSession(userId, {
			ip,
			userAgent: request.headers.get('user-agent') ?? undefined
		});
		setSessionCookie(cookies, created.token, created.expiresAt);
		dropCookie(cookies, SETUP_COOKIE);
		audit(username, 'setup.completed', undefined, undefined, ip);
		redirect(303, localizeHref('/'));
	}
};
