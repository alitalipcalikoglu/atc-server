import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { listLoginUsers } from '#lib/server/security/security.js';
import { listTerminalSessions } from '#lib/server/host/terminal.js';
import type { RequestHandler } from './$types';

/** GET /api/terminal/sessions — what the terminal window opens with: the open shells and the accounts. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const [sessions, users] = await Promise.all([
		listTerminalSessions(),
		listLoginUsers().catch(() => ['root'])
	]);
	return json({
		sessions,
		users,
		me: signedIn(event).username
	} satisfies Replies['terminal/sessions']);
};
