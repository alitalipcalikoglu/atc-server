// A stand-in for the agent that is held to the agent's own table. The real agent parses the
// parameters of every call and the panel parses every answer; a stand-in inside the panel's
// process did neither, so a call the real agent refuses, or an answer of another shape, passed
// every browser test and failed on the first real server (audit 2026-12-23).
import { ops, type OpName, type OpParams, type OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from './client.js';

export function checked(fake: AgentLike): AgentLike {
	return {
		async call(op, params, opts) {
			const schema = ops[op];
			const asked = schema.params.safeParse(params);
			if (!asked.success)
				throw new AgentError('bad_request', `invalid params for ${op}: ${asked.error.message}`);
			const answer = await fake.call(op, asked.data as typeof params, opts);
			const got = schema.result.safeParse(answer);
			if (!got.success)
				throw new AgentError(
					'internal',
					`the stand-in's answer to ${op} is not the agent's: ${got.error.message}`
				);
			return got.data as typeof answer;
		}
	};
}

/** What a stand-in does with an operation, with the types of the agent's own table. */
export type Handlers = {
	[N in OpName]?: (
		params: OpParams<N>,
		say: (event: string, data: unknown) => void,
		signal?: AbortSignal
	) => OpResult<N> | Promise<OpResult<N>>;
};
type Handler = (params: unknown, say: unknown, signal?: AbortSignal) => unknown;

/** A stand-in made of its operations; one it does not have is refused as the agent does. */
export const answering = (handlers: Handlers): AgentLike => ({
	async call(op, params, opts) {
		const handler = (handlers as Record<string, Handler | undefined>)[op];
		if (!handler) throw new AgentError('unknown_op', `no stand-in for ${op}`);
		return (await handler(params, opts?.onEvent ?? (() => undefined), opts?.signal)) as never;
	}
});

/** A stream of a stand-in: `start` begins it and gives the way to end it. */
export const following = (
	signal: AbortSignal | undefined,
	start: () => () => void
): Promise<{ ended: true }> =>
	new Promise((resolve) => {
		if (signal?.aborted) return resolve({ ended: true });
		const stop = start();
		signal?.addEventListener('abort', () => (stop(), resolve({ ended: true })), { once: true });
	});
