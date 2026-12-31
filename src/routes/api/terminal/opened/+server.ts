// Called by server/index.mjs right before a new shell starts: it belongs in the audit log like every
// other thing done as root.
import { auditBy } from '#lib/server/platform/action-kit.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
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
	auditBy(
		event,
		container ? 'terminal.open.container' : 'terminal.open',
		container ?? user ?? 'root'
	);
	return json({ ok: true, username });
};
