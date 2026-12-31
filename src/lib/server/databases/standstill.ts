// A database that takes a connection and never answers holds its dump, and with it the whole backup,
// for as long as nobody looks: a dump itself has no time limit, a big one takes hours. So one small
// question comes first, and that one has a limit; and a dump that brings nothing new for a long while
// (`DUMP_STALL_MS`) is ended by the agent.
import type { OpParams } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';

/** A busy server answers `select 1` late, not after a minute. */
export const ANSWER_MS = 60_000;

/** How long a dump may bring nothing new: a lock somebody holds ends, a database that hangs does not. */
export const DUMP_STALL_MS = 60 * 60_000;

/**
 * Throws when the database in the container says nothing at all in time. Any other failure (a login
 * that is refused, a client that is not there) is left to the dump, whose own words say more.
 */
export async function assertAnswers(
	a: AgentLike,
	ask: Pick<OpParams<'docker.exec'>, 'id' | 'cmd' | 'env'>,
	signal?: AbortSignal
): Promise<void> {
	try {
		await a.call(
			'docker.exec',
			{ ...ask, timeoutMs: ANSWER_MS },
			{ timeoutMs: ANSWER_MS + 30_000, signal }
		);
	} catch (e) {
		signal?.throwIfAborted();
		if (e instanceof AgentError && e.code === 'timeout')
			throw new Error(
				`${ask.id} did not answer within ${ANSWER_MS / 1000} seconds; its dump was not started`,
				{ cause: e }
			);
	}
}
