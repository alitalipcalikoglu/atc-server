// A long command of a job (package installs, compose): its output goes to the job log line by line,
// and it runs as a background worker.
import type { OpContext } from './registry.ts';
import { execLines } from '../exec.ts';

export function stream(
	cmd: string,
	args: readonly string[],
	ctx: OpContext,
	timeoutMs: number
): Promise<number> {
	ctx.emit('log', { line: `$ ${cmd} ${args.join(' ')}` });
	return execLines(cmd, args, {
		timeoutMs,
		signal: ctx.signal,
		worker: { quiet: false },
		onLine: (line) => ctx.emit('log', { line })
	});
}
