// Panel-side view of the agent's pty sessions (the bytes themselves flow through server/index.mjs).
import { agent } from '#lib/server/agent/client.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type TerminalSession = OpResult<'terminal.list'>['sessions'][number];

/** Detached shells that can be resumed, newest first; empty when the agent is unreachable. */
export async function listTerminalSessions(): Promise<TerminalSession[]> {
	try {
		return (await agent.call('terminal.list', {}, { timeoutMs: 3000 })).sessions
			.filter((s) => !s.attached)
			.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
	} catch {
		return [];
	}
}
