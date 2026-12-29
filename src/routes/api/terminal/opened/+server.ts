// Called by server/index.mjs right before a new shell starts: it belongs in the audit log like every
// other thing done as root.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';

const body = z
	.object({ user: z.string().max(64).nullable(), container: z.string().max(200).nullable() })
	.strict();

export const POST: RequestHandler = async (event) => {
	requireSudoApi(event);
	const what = body.safeParse(await event.request.json().catch(() => null));
	if (!what.success) error(400, { message: 'invalid' });
	const { user, container } = what.data;
	const { username } = signedIn(event);
	audit(
		username,
		container ? 'terminal.open.container' : 'terminal.open',
		container ?? user ?? 'root',
		undefined,
		event.getClientAddress()
	);
	return json({ ok: true, username });
};
