// Panel-side view of the agent's pty sessions (the bytes themselves flow through server/index.mjs).
import { agent } from '#lib/server/agent/client.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type TerminalSession = OpResult<'terminal.list'>['sessions'][number];

/** The open shells as the agent has them; throws when it does not answer. */
export const openShells = async (): Promise<TerminalSession[]> =>
	(await agent.call('terminal.list', {}, { timeoutMs: 3000 })).sessions;

/** Every shell the agent holds, attached ones included, newest first; empty when the agent is unreachable. */
export async function listTerminalSessions(): Promise<TerminalSession[]> {
	try {
		return (await openShells()).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	} catch {
		return [];
	}
}
