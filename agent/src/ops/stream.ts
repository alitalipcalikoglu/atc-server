// A long command of a job (package installs, compose): its output goes to the job log line by line,
// and it runs as a background worker.
import type { OpContext } from './registry.ts';
import { execLines } from '../exec.ts';
import type { Step } from '../os/types.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

export function stream(
	cmd: string,
	args: readonly string[],
	ctx: OpContext,
	timeoutMs: number,
	env?: Record<string, string>,
	/** Written to the command's standard input. */
	input?: string
): Promise<number> {
	ctx.emit('log', { line: `$ ${cmd} ${args.join(' ')}` });
	return execLines(cmd, args, {
		timeoutMs,
		env,
		input,
		signal: ctx.signal,
		worker: { quiet: false },
		onLine: (line) => ctx.emit('log', { line })
	});
}

/** The steps of an installation: each is logged, and the first that fails ends the job. */
export const jobStep =
	(ctx: OpContext): Step =>
	async (cmd, args, { timeoutMs = 900_000, env } = {}) => {
		const code = await stream(cmd, args, ctx, timeoutMs, env);
		if (code !== 0) throw new AgentError('exec_failed', `${cmd} exited with ${code}`, { code });
	};
