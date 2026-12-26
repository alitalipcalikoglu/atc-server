// Deleting what a record of the panel stands for. A delete that failed (an error of the disk, a
// read-only disk, a time limit, an agent that is busy) is not a delete that had nothing to do:
// only "not there" counts as gone. Whoever calls keeps its record on any other answer, so that
// what is still on the disk stays listed and can be deleted again.
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';

export async function removeGone(
	a: Pick<AgentLike, 'call'>,
	path: string,
	{ recursive, timeoutMs, signal }: { recursive: boolean; timeoutMs?: number; signal?: AbortSignal }
): Promise<void> {
	await a
		.call(
			'fs.delete',
			{ paths: [path], recursive },
			{ ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(signal ? { signal } : {}) }
		)
		.catch((e: unknown) => {
			if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
		});
}
