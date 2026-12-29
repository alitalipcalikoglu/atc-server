// What the browser needs to make a passkey for the account that is signed in. Nothing changes yet:
// the settings page's `passkeyAdd` stores what the device answers.
import { error, json } from '@sveltejs/kit';
import { appName } from '#lib/brand.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { beginPasskey, passkeyPlace } from '#lib/server/auth/passkeys.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { getSetting } from '#lib/server/settings.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const rpId = passkeyPlace(event.request, event.url);
	if (!rpId) error(409, { message: m.passkeys_no_domain() });
	const rpName = appName(getSetting('app_name'));
	const options = await beginPasskey(signedIn(event), { cookies: event.cookies, rpId, rpName });
	return json({ options }, { headers: { 'cache-control': 'no-store' } });
};
