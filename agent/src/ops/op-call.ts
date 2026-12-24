// For tests: runs an operation as the server does, with its parameters checked first and its answer
// checked after.
import type { z } from 'zod';
import { ops, type OpName, type OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { getOp, type OpContext } from './registry.ts';

export async function callOp<N extends OpName>(
	name: N,
	params: z.input<(typeof ops)[N]['params']>,
	emit: (event: string, data: unknown) => void = () => {},
	/** What the server gives an operation besides: how much waits for the caller, its signal. */
	more: Partial<OpContext> = {}
): Promise<OpResult<N>> {
	const op = getOp(name);
	if (!op) throw new Error(`no op ${name}`);
	const out = await op.handler(op.params.parse(params) as never, {
		id: 'test',
		emit,
		signal: new AbortController().signal,
		...more
	});
	return op.result.parse(out) as OpResult<N>;
}
