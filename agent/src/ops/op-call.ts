// For tests: runs an operation as the server does, with its parameters checked first and its answer
// checked after.
import type { OpName, OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { getOp } from './registry.ts';

export async function callOp<N extends OpName>(
	name: N,
	params: OpParams<N>,
	emit: (event: string, data: unknown) => void = () => {}
): Promise<OpResult<N>> {
	const op = getOp(name);
	if (!op) throw new Error(`no op ${name}`);
	const out = await op.handler(op.params.parse(params) as never, {
		id: 'test',
		emit,
		signal: new AbortController().signal
	});
	return op.result.parse(out) as OpResult<N>;
}
