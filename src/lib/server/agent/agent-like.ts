import type { OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';

/** What code that calls the agent needs of it: tests pass a fake with this shape. */
export type AgentLike = {
	call<N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts?: {
			timeoutMs?: number;
			idleMs?: number;
			onEvent?: (event: string, data: unknown) => void;
			signal?: AbortSignal;
		}
	): Promise<OpResult<N>>;
};
