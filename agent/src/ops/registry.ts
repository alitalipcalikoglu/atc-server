import type { z } from 'zod';
import {
	ops,
	type OpName,
	type OpParams,
	type OpResult
} from '../../../src/lib/shared/agent/ops.ts';

export type OpContext = {
	/** Request id; streamed ops use it as their session key. */
	id: string;
	/** Emit a streamed event to the caller (long-running ops). */
	emit: (event: 'log' | 'progress', data: unknown) => void;
	signal: AbortSignal;
	/** Before the first byte of work whose size is known only now: rejects when there is no room. */
	room?: (bytes: number) => Promise<void>;
	/** Bytes written to the caller's socket that it has not read yet (a source that can wait checks it). */
	backlog?: () => number;
	/** Calls `fn` once the caller has read what was waiting. */
	onDrain?: (fn: () => void) => void;
};

export type OpHandler<N extends OpName> = (
	params: OpParams<N>,
	ctx: OpContext
) => Promise<OpResult<N>>;

// Stored type-erased; defineOp/getOp are the typed boundary.
const handlers = new Map<OpName, OpHandler<OpName>>();

export function defineOp<N extends OpName>(name: N, handler: OpHandler<N>): void {
	if (handlers.has(name)) throw new Error(`op ${name} defined twice`);
	handlers.set(name, handler);
}

export function getOp<N extends OpName>(
	name: N
): { handler: OpHandler<N>; params: z.ZodType; result: z.ZodType } | undefined {
	const handler = handlers.get(name);
	if (!handler) return undefined;
	return { handler, params: ops[name].params, result: ops[name].result };
}

export function definedOps(): OpName[] {
	return [...handlers.keys()];
}
