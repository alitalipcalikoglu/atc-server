import type { Actions, PageServerLoad } from './$types';
import { requireSudo } from '#lib/server/auth/guard.js';
import { closeAllSessionsAction, closeSessionAction } from '#lib/server/terminal-actions.js';
import { listTerminalSessions } from '#lib/server/terminal.js';

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	return { sessions: await listTerminalSessions() };
};

export const actions: Actions = { close: closeSessionAction, closeAll: closeAllSessionsAction };
