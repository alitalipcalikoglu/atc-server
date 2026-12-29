// Called by server/index.mjs before a page goes on with a shell that is open. One that another
// administrator opened shows what they did in it: it is taken over only when asked for, and that is
// written down.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { openShells } from '#lib/server/host/terminal.js';

const body = z.object({ id: z.string().min(1).max(64), take: z.boolean() }).strict();

export const POST: RequestHandler = async (event) => {
	requireSudoApi(event);
	const what = body.safeParse(await event.request.json().catch(() => null));
	if (!what.success) error(400, { message: 'invalid' });
	const { id, take } = what.data;
	const { username } = signedIn(event);
	const shell = (await openShells()).find((s) => s.id === id);
	// one that has ended meanwhile: the agent says so
	if (!shell || shell.by === username) return json({ ok: true });
	if (!take) return json({ ok: false });
	audit(
		username,
		'terminal.takeover',
		shell.user,
		{ id, openedBy: shell.by },
		event.getClientAddress()
	);
	return json({ ok: true });
};
