import { error, redirect } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { appName } from '#lib/brand.js';
import { cookieOptions, setSessionCookie } from '#lib/server/auth/cookies.js';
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
import { audit } from '#lib/server/audit.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { getDb } from '#lib/server/db/index.js';
import { user } from '#lib/server/db/schema.js';
import { parseForm } from '#lib/server/forms.js';
import { checkPasswordPolicy, hashPassword } from '#lib/server/security/password.js';
import { setupTokenByIp } from '#lib/server/security/ratelimit.js';
import { generateRecoveryCodes, hashRecoveryCodes } from '#lib/server/security/recovery.js';
import { generateTotpSecret, totpQrSvg, totpUri, verifyTotp } from '#lib/server/security/totp.js';
import { passwordProblemMessage } from '#lib/server/auth/messages.js';
import { getSetting } from '#lib/server/settings.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

function guard(): void {
	if (isSetupDone()) error(404, 'Not found');
}

export const load: PageServerLoad = async ({ cookies }) => {
	guard();
	const state = openSetupState(cookies.get(SETUP_COOKIE));
	const step = state?.step ?? 1;
	let qrSvg: string | undefined;
	let secret: string | undefined;
	if (state?.step === 3 && state.totpSecret && state.username) {
		secret = state.totpSecret;
		qrSvg = await totpQrSvg(totpUri(secret, appName(getSetting('app_name')), state.username));
	}
	return {
		step,
		username: state?.username,
		secret,
		qrSvg,
		recoveryCodes: state?.step === 4 ? state.recoveryCodes : undefined
	};
};

function saveState(cookies: import('@sveltejs/kit').Cookies, state: SetupState): void {
	cookies.set(SETUP_COOKIE, sealSetupState(state), cookieOptions(SETUP_TTL_MS / 1000));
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
const codeSchema = z.object({ code: z.string().trim().min(1).max(16) }).strict();
const finishSchema = z.object({ saved: z.literal('yes') }).strict();

interface Result {
	error?: string;
	fieldErrors?: Record<string, string>;
	values?: { username: string };
}

export const actions: Actions = {
	token: async ({ request, cookies, getClientAddress }): Promise<Result> => {
		guard();
		const ip = getClientAddress();
		const wait = setupTokenByIp.blockedFor(ip);
		if (wait > 0) return { error: m.setup_token_locked({ minutes: Math.ceil(wait / 60) }) };
		const parsed = await parseForm(request, tokenSchema);
		if (!parsed.data) return { fieldErrors: { token: m.error_required() } };
		if (!checkSetupToken(parsed.data.token)) {
			setupTokenByIp.fail(ip);
			audit('setup', 'setup.token.fail', undefined, undefined, ip);
			return { fieldErrors: { token: m.setup_token_invalid() } };
		}
		setupTokenByIp.reset(ip);
		saveState(cookies, { step: 2 });
		redirect(303, `${localizeHref('/setup')}?step=2`);
	},

	account: async ({ request, cookies }): Promise<Result> => {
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
		saveState(cookies, {
			step: 3,
			username,
			passwordHash: await hashPassword(password),
			totpSecret: generateTotpSecret()
		});
		redirect(303, `${localizeHref('/setup')}?step=3`);
	},

	totp: async ({ request, cookies }): Promise<Result> => {
		guard();
		const state = requireState(cookies, 3);
		if (!state?.totpSecret) redirect(303, localizeHref('/setup'));
		const parsed = await parseForm(request, codeSchema);
		if (!parsed.data) return { fieldErrors: { code: m.error_required() } };
		const counter = verifyTotp(state.totpSecret, parsed.data.code.replace(/\s+/g, ''), null);
		if (counter === null) return { fieldErrors: { code: m.auth_code_invalid() } };
		saveState(cookies, {
			...state,
			step: 4,
			totpCounter: counter,
			recoveryCodes: generateRecoveryCodes()
		});
		redirect(303, `${localizeHref('/setup')}?step=4`);
	},

	finish: async ({ request, cookies, getClientAddress }): Promise<Result> => {
		guard();
		const state = requireState(cookies, 4);
		if (!state?.username || !state.passwordHash || !state.totpSecret || !state.recoveryCodes) {
			redirect(303, localizeHref('/setup'));
		}
		const parsed = await parseForm(request, finishSchema);
		if (!parsed.data) return { fieldErrors: { saved: m.setup_codes_confirm_required() } };
		const hashes = await hashRecoveryCodes(state.recoveryCodes);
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
					username: state.username!,
					passwordHash: state.passwordHash!,
					totpSecretEnc: encryptSecret(state.totpSecret!),
					totpEnabled: true,
					totpLastCounter: state.totpCounter ?? null,
					recoveryCodes: JSON.stringify(hashes),
					createdAt: now,
					updatedAt: now
				})
				.returning({ id: user.id })
				.get().id;
		});
		if (userId === null) error(404, 'Not found');
		markSetupDone();
		removeSetupToken();
		const ip = getClientAddress();
		const created = createSession(userId, {
			ip,
			userAgent: request.headers.get('user-agent') ?? undefined
		});
		setSessionCookie(cookies, created.token, created.expiresAt);
		cookies.delete(SETUP_COOKIE, { path: '/' });
		audit(state.username, 'setup.completed', undefined, undefined, ip);
		redirect(303, localizeHref('/'));
	}
};
