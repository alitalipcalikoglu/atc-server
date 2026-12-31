// One operation in a process of its own: what the agent and its worker say to each other, a line of
// JSON at a time.
import { Lines } from './lines.ts';
import { isOpName, type OpName } from '../../src/lib/shared/agent/ops.ts';
import { AgentError, MAX_FRAME_BYTES } from '../../src/lib/shared/agent/protocol.ts';
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { endable } from './endable.ts';
import { getOp, type OpContext } from './ops/registry.ts';
import { asWorker } from './worker.ts';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Failure = { code: string; message: string; detail?: unknown };

type Reply =
	| { room: number }
	| { event: 'log' | 'progress'; data: unknown }
	| { result: unknown }
	| { error: Failure };

/** What the agent answers to `room`. */
type Room = { error?: Failure };

const failed = (e: unknown): Failure => {
	const { code, message, detail } =
		e instanceof AgentError ? e : new AgentError('internal', errMessage(e));
	return { code, message, detail };
};

const raised = ({ code, message, detail }: Failure) =>
	new AgentError(code as AgentError['code'], message, detail);

/** The longest line of a worker: a result that the panel could be sent at all is far below it. */
const REPLY_MAX = 4 * MAX_FRAME_BYTES;

/** Runs an operation in a worker process; events, result and errors come back as if it ran here. */
export async function runInWorker(
	op: OpName,
	params: unknown,
	ctx: Pick<OpContext, 'emit' | 'signal' | 'room'>
): Promise<unknown> {
	const run = asWorker(process.execPath, [process.argv[1]!, '--worker', op]);
	const child = spawn(run.cmd, run.args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
	return new Promise((resolve, reject) => {
		let reply: Reply | null = null;
		// one that does not end on SIGTERM is killed: its end is what frees the lock of the op, so it
		// is waited for
		const group = endable(child, { signal: ctx.signal, letGoMs: null });
		const lines = new Lines(
			(line) => {
				if (!line.startsWith('{')) return;
				let msg: Reply;
				try {
					msg = JSON.parse(line) as Reply;
				} catch {
					// no line of the worker's own: thrown here it left a listener and ended the agent
					return;
				}
				if ('event' in msg) ctx.emit(msg.event, msg.data);
				else if ('room' in msg)
					void Promise.resolve(ctx.room?.(msg.room))
						.then(
							(): Room => ({}),
							(e: unknown): Room => ({ error: failed(e) })
						)
						.then((answer) => child.stdin.write(`${JSON.stringify(answer)}\n`));
				else reply = msg;
			},
			{ max: REPLY_MAX }
		);
		child.stdout.on('data', (chunk: Buffer) => lines.pushBytes(chunk));
		child.on('error', (e) => {
			group.over();
			reject(new AgentError('exec_failed', `${op}: ${e.message}`));
		});
		child.on('close', (code, signal) => {
			group.over();
			if (reply && 'result' in reply) resolve(reply.result);
			else if (reply && 'error' in reply) reject(raised(reply.error));
			else if (ctx.signal.aborted) reject(new AgentError('cancelled', `${op}: cancelled`));
			else reject(new AgentError('exec_failed', `${op}: worker ended with ${signal ?? code}`));
		});
		child.stdin.on('error', () => undefined);
		// stays open: the answers to what it asks follow
		child.stdin.write(`${JSON.stringify(params)}\n`);
	});
}

/** The other side: reads the parameters from stdin, runs the operation, writes one line per event. */
export async function workerMain(op: string): Promise<number> {
	const write = (msg: Reply) =>
		new Promise<void>((done) => process.stdout.write(`${JSON.stringify(msg)}\n`, () => done()));
	const controller = new AbortController();
	process.on('SIGTERM', () => controller.abort());
	try {
		const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
		const next = async (): Promise<string> => {
			const line = await lines.next();
			if (line.done) throw new AgentError('cancelled', `${op}: the agent is gone`);
			return line.value;
		};
		const def = isOpName(op) ? getOp(op) : undefined;
		if (!def) throw new AgentError('unknown_op', `unknown op ${op}`);
		const result = await def.handler(def.params.parse(JSON.parse(await next())) as never, {
			id: 'worker',
			signal: controller.signal,
			room: async (bytes) => {
				await write({ room: bytes });
				const { error } = JSON.parse(await next()) as Room;
				if (error) throw raised(error);
			},
			emit: (event, data) => void write({ event, data })
		});
		await write({ result });
		return 0;
	} catch (e) {
		await write({ error: failed(e) });
		return 1;
	}
}
