// A long command of a job (package installs, compose): its output goes to the job log line by line,
// and it runs as a background worker.
import type { OpContext } from './registry.ts';
import { execLines } from '../exec.ts';
import { LINE_PIECE } from '../lines.ts';
import { gapLine, LineMeter } from '../output-flow.ts';
import type { Step } from '../os/types.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

type StreamOptions = {
	/** Ends the command when it wrote nothing for this long (then `timeoutMs` is its outer bound). */
	idleMs?: number;
	/** What the command is started through; the log names the command itself. */
	inside?: (cmd: string, args: readonly string[]) => { cmd: string; args: string[] };
};

export function stream(
	cmd: string,
	args: readonly string[],
	ctx: OpContext,
	timeoutMs: number,
	env?: Record<string, string>,
	/** Written to the command's standard input. */
	input?: string,
	{ idleMs, inside }: StreamOptions = {}
): Promise<number> {
	ctx.emit('log', { line: `$ ${cmd} ${args.join(' ')}` });
	const meter = jobLines(ctx);
	const run = inside?.(cmd, args) ?? { cmd, args };
	return execLines(run.cmd, run.args, {
		timeoutMs,
		idleMs,
		env,
		input,
		signal: ctx.signal,
		worker: { quiet: false },
		flow: ctx,
		lineMax: LINE_PIECE,
		onLine: (line) => meter.push({ line })
	}).finally(() => meter.flush());
}

/** The lines of a command on their way to a job log, measured (output-flow.ts). */
export const jobLines = (ctx: OpContext): LineMeter<{ line: string }> =>
	new LineMeter(
		(l) => ctx.emit('log', l),
		(n) => ({ line: gapLine(n) })
	);

/** The steps of an installation: each is logged, and the first that fails ends the job. */
export const jobStep =
	(ctx: OpContext): Step =>
	async (cmd, args, { timeoutMs = 900_000, env } = {}) => {
		const code = await stream(cmd, args, ctx, timeoutMs, env);
		if (code !== 0) throw new AgentError('exec_failed', `${cmd} exited with ${code}`, { code });
	};
