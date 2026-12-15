import type { Actions, PageServerLoad } from './$types';
import { requireSudo } from '#lib/server/auth/guard.js';
import { closeAllSessionsAction, closeSessionAction } from '#lib/server/terminal-actions.js';
import { listLoginUsers } from '#lib/server/security.js';
import { listTerminalSessions } from '#lib/server/terminal.js';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.terminal);
	requireSudo(event);
	const [sessions, users] = await Promise.all([
		listTerminalSessions(),
		listLoginUsers().catch(() => ['root'])
	]);
	return { sessions, users };
};

export const actions: Actions = { close: closeSessionAction, closeAll: closeAllSessionsAction };
