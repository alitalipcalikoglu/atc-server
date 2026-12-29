// Signing in with a passkey: GET gives the browser a question, POST takes the answer of the device.
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { completeLogin, recordAttempt } from '#lib/server/auth/login.js';
import { nextPage } from '#lib/server/auth/next-page.js';
import {
	askForPasskey,
	checkPasskey,
	passkeyAnswer,
	passkeyHost,
	passkeysAt
} from '#lib/server/auth/passkeys.js';
import { getDb } from '#lib/server/db/index.js';
import { audit } from '#lib/server/platform/audit.js';
import { auditGuest, countGuest } from '#lib/server/platform/audit-guest.js';
import { networkOf } from '#lib/server/platform/network.js';
import { loginByIp } from '#lib/server/security/ratelimit.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ request, cookies }) => {
	const rpId = passkeyHost(request);
	if (!rpId || !passkeysAt(rpId)) error(404, { message: m.passkey_failed() });
	const options = await askForPasskey(cookies, rpId);
	return json({ options }, { headers: { 'cache-control': 'no-store' } });
};

const body = z.object({ credential: passkeyAnswer, next: z.string().max(2048) }).strict();

export const POST: RequestHandler = async ({ request, cookies, getClientAddress }) => {
	const ip = getClientAddress();
	const no = (message: string) => json({ error: message });
	const wait = loginByIp.blockedFor(networkOf(ip));
	if (wait > 0) {
		countGuest('auth.passkey.fail', ip);
		return no(m.auth_login_locked({ minutes: Math.ceil(wait / 60) }));
	}
	const given = body.safeParse(await request.json().catch(() => null));
	const found = given.success ? await checkPasskey(cookies, given.data.credential) : null;
	if (!given.success || !found) {
		loginByIp.fail(networkOf(ip));
		auditGuest('unknown', 'auth.passkey.fail', undefined, ip);
		return no(m.passkey_refused());
	}
	const to = await nextPage(given.data.next);
	if (!completeLogin(found.row, { cookies, request, ip })) return no(m.passkey_refused());
	// the place is known from now on, as after a password (login.ts)
	recordAttempt(getDb(), ip, found.row.username, true, Date.now());
	audit(found.row.username, 'auth.passkey.ok', found.name, undefined, ip);
	return json({ to });
};
