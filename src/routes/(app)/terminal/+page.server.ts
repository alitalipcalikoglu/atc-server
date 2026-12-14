import type { PageServerLoad } from './$types';
import { requireSudo } from '#lib/server/auth/guard.js';
import { listTerminalSessions } from '#lib/server/terminal.js';

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	return { sessions: await listTerminalSessions() };
};
