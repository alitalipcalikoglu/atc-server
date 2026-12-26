// A stand-in for the agent that is held to the agent's own table. The real agent parses the
// parameters of every call and the panel parses every answer; a stand-in inside the panel's
// process did neither, so a call the real agent refuses, or an answer of another shape, passed
// every browser test and failed on the first real server (audit 2026-12-23).
import { ops, type OpName, type OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from './client.js';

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

/**
 * An answer a module makes up for itself under the browser tests, held to the agent's table as well:
 * one of another shape made every browser test pass and the page break on a server (audit 2026-12-26).
 */
export const standsFor = <N extends OpName>(op: N, answer: OpResult<N>): OpResult<N> =>
	ops[op].result.parse(answer) as OpResult<N>;

/** Loads a stand-in; its module is read only when the panel runs without an agent. */
export type StandIn = () => Promise<AgentLike>;

const held = new WeakMap<StandIn, AgentLike>();

/**
 * The agent a module talks to: the one it was given (a test), its stand-in while the panel runs
 * without an agent (the browser tests), or the agent. One place: four modules chose by themselves.
 */
export function agentOr(standIn: StandIn, given?: AgentLike): AgentLike {
	if (given) return given;
	if (!fake()) return agent;
	let safe = held.get(standIn);
	if (!safe) {
		let loaded: Promise<AgentLike> | undefined;
		safe = {
			call: async (op, params, opts) =>
				(await (loaded ??= standIn().then(checked))).call(op, params, opts)
		};
		held.set(standIn, safe);
	}
	return safe;
}
