// Starts the background workers (worker.ts) and runs whole operations in a process of their own.
// Copying in this process would share its few file threads: one dead network disk could then stop
// every other request. The same bundle is started again with `--worker <op>` instead.
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { getOp, type OpContext } from './ops/registry.ts';
import {
	asWorker,
	enableWorkers,
	keepArguments,
	sliceFile,
	WORKER_SLICE,
	workerCommand
} from './worker.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { isOpName, type OpName } from '../../src/lib/shared/agent/ops.ts';

/** Operations that move data inside Node instead of a child command. */
export const WORKER_OPS: ReadonlySet<OpName> = new Set<OpName>([
	'fs.transfer',
	'sqlite.copies',
	'sqlite.putBack'
]);
const SLICE_FILE = `/run/systemd/system/${WORKER_SLICE}`;

/** Arguments must reach a worker as they are: `${…}` belongs to the script, not to systemd-run. */
export async function chooseExpansion(): Promise<void> {
	const literal = 'a${ATC_PROBE#b}c$ATC_PROBE';
	const arrives = async (option: readonly string[]): Promise<boolean> => {
		keepArguments(option);
		const probe = workerCommand('printf', ['%s', literal]);
		return (await exec(probe.cmd, probe.args, { timeoutMs: 20_000 })).stdout === literal;
	};
	// before 254 the option is unknown and nothing is replaced
	if (await arrives(['--expand-environment=no']).catch(() => false)) return;
	if (!(await arrives([]))) throw new Error('systemd-run changes the arguments it is given');
}

/** Writes the slice; called once before the agent takes requests. */
export async function prepareWorkers(): Promise<void> {
	if (process.getuid?.() !== 0) return;
	try {
		const text = sliceFile();
		if ((await readFile(SLICE_FILE, 'utf8').catch(() => '')) !== text) {
			await mkdir('/run/systemd/system', { recursive: true });
			await writeFile(SLICE_FILE, text);
			await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
		}
		// workers of an agent that is gone: nobody reads what they say, and the new agent's locks
		// know nothing of them, so the same folder or repository could be worked on twice (review)
		await exec('systemctl', ['stop', WORKER_SLICE], { timeoutMs: 60_000 }).catch((err: unknown) =>
			log.warn({ err }, 'could not stop the workers of the previous agent')
		);
		await chooseExpansion();
		enableWorkers();
	} catch (err) {
		log.error({ err }, 'background workers are not available; heavy work runs without limits');
	}
}

type Reply =
	| { event: 'log' | 'progress'; data: unknown }
	| { result: unknown }
	| { error: { code: string; message: string; detail?: unknown } };

/** Runs an operation in a worker process; events, result and errors come back as if it ran here. */
export async function runInWorker(
	op: OpName,
	params: unknown,
	ctx: Pick<OpContext, 'emit' | 'signal'>
): Promise<unknown> {
	const run = asWorker(process.execPath, [process.argv[1]!, '--worker', op]);
	const child = spawn(run.cmd, run.args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
	return new Promise((resolve, reject) => {
		let reply: Reply | null = null;
		let buf = '';
		const stop = () => {
			try {
				if (child.pid) process.kill(-child.pid, 'SIGTERM');
			} catch {
				/* gone */
			}
		};
		ctx.signal.addEventListener('abort', stop, { once: true });
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (c: string) => {
			buf += c;
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				if (!line.startsWith('{')) continue;
				const msg = JSON.parse(line) as Reply;
				if ('event' in msg) ctx.emit(msg.event, msg.data);
				else reply = msg;
			}
		});
		child.on('error', (e) => reject(new AgentError('exec_failed', `${op}: ${e.message}`)));
		child.on('close', (code, signal) => {
			ctx.signal.removeEventListener('abort', stop);
			if (reply && 'result' in reply) resolve(reply.result);
			else if (reply && 'error' in reply)
				reject(
					new AgentError(
						reply.error.code as AgentError['code'],
						reply.error.message,
						reply.error.detail
					)
				);
			else if (ctx.signal.aborted) reject(new AgentError('cancelled', `${op}: cancelled`));
			else reject(new AgentError('exec_failed', `${op}: worker ended with ${signal ?? code}`));
		});
		child.stdin.on('error', () => undefined);
		child.stdin.end(JSON.stringify(params));
	});
}

/** The other side: reads the parameters from stdin, runs the operation, writes one line per event. */
export async function workerMain(op: string): Promise<number> {
	const write = (msg: Reply) =>
		new Promise<void>((done) => process.stdout.write(`${JSON.stringify(msg)}\n`, () => done()));
	const controller = new AbortController();
	process.on('SIGTERM', () => controller.abort());
	try {
		let text = '';
		for await (const chunk of process.stdin) text += String(chunk);
		const def = isOpName(op) ? getOp(op) : undefined;
		if (!def) throw new AgentError('unknown_op', `unknown op ${op}`);
		const result = await def.handler(def.params.parse(JSON.parse(text)) as never, {
			id: 'worker',
			signal: controller.signal,
			emit: (event, data) => void write({ event, data })
		});
		await write({ result });
		return 0;
	} catch (e) {
		const err =
			e instanceof AgentError
				? e
				: new AgentError('internal', e instanceof Error ? e.message : String(e));
		await write({ error: { code: err.code, message: err.message, detail: err.detail } });
		return 1;
	}
}
