// Starts the background workers (worker.ts) and runs whole operations in a process of their own.
// Copying in this process would share its few file threads: one dead network disk could then stop
// every other request. The same bundle is started again with `--worker <op>` instead.
import { spawn } from 'node:child_process';
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { getOp, type OpContext } from './ops/registry.ts';
import {
	asWorker,
	enableWorkers,
	holdWorkers,
	keepArguments,
	sliceFile,
	WORKER_MARK,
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

const CGROUPS = '/sys/fs/cgroup';

/** Whether a process of the slice still lives, whatever systemd thinks of its unit. */
export async function workersAlive(root = CGROUPS): Promise<boolean> {
	const events = `${root}/system.slice/${WORKER_SLICE}/cgroup.events`;
	try {
		return /^populated 1$/m.test(await readFile(events, 'utf8'));
	} catch (err) {
		const unified = await access(`${root}/cgroup.controllers`).then(
			() => true,
			() => false
		);
		// no such slice: nothing in it. Any other answer, or no cgroup v2 here: systemd is asked
		if (unified && (err as NodeJS.ErrnoException).code === 'ENOENT') return false;
		const r = await exec('systemctl', ['is-active', WORKER_SLICE], { okCodes: [0, 3, 4] });
		return r.stdout.trim() === 'active';
	}
}

/** Workers that ran without systemd-run: outside the slice, known by the mark in their environment. */
export async function markedWorkers(proc = '/proc'): Promise<number[]> {
	const found: number[] = [];
	for (const name of await readdir(proc)) {
		if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
		// gone meanwhile, or the kernel's own: not one of them
		const env = await readFile(`${proc}/${name}/environ`, 'utf8').catch(() => '');
		if (env.split('\0').includes(`${WORKER_MARK}=1`)) found.push(Number(name));
	}
	return found;
}
const signalMarked = async (signal: NodeJS.Signals): Promise<void> => {
	for (const pid of await markedWorkers())
		try {
			process.kill(pid, signal);
		} catch {
			/* gone */
		}
};

/** How long the start of the agent waits for the old workers before it takes requests without them. */
export const LEFTOVER_WAIT_MS = 15_000;

/**
 * Ends the workers of an agent that is gone: nobody reads what they say, and the new agent's locks
 * know nothing of them. Resolves when none is left. Review: a stop that failed or took too long was
 * only logged, and new work began beside the old. One stuck in the kernel (a dead network disk)
 * cannot be killed; it is waited for as long as it takes.
 */
export async function endLeftovers(
	steps = {
		stop: async (): Promise<unknown> => {
			await signalMarked('SIGTERM');
			return exec('systemctl', ['stop', WORKER_SLICE], { timeoutMs: 45_000 });
		},
		kill: async (): Promise<unknown> => {
			await signalMarked('SIGKILL');
			return exec('systemctl', ['kill', '--signal=SIGKILL', WORKER_SLICE]);
		},
		alive: async () => (await markedWorkers()).length > 0 || (await workersAlive()),
		pause: () => delay(1000)
	}
): Promise<void> {
	for (let round = 0; ; round++) {
		await steps.stop().catch((err: unknown) => {
			if (round === 0) log.warn({ err }, 'could not stop the workers of the previous agent');
		});
		// no answer is not "none left"; what was just asked to end gets a moment (restic takes its
		// lock away)
		for (let look = 0; look < 5; look++) {
			if (!(await steps.alive().catch(() => true))) return;
			if (look < 4) await steps.pause();
		}
		if (round === 0) log.warn('workers of the previous agent still run; heavy work waits');
		await steps.kill().catch(() => undefined);
		await steps.pause();
	}
}

const RETRY_MS = 5 * 60_000;
/** Limits for heavy work; without them it goes on at the lowest priority and they are tried again. */
export async function startWorkers(retryMs = RETRY_MS): Promise<void> {
	try {
		await chooseExpansion();
		enableWorkers('scope');
	} catch (err) {
		// stopping all heavy work would stop the backups too: the panel tells the admin instead
		log.error({ err }, 'heavy work has no memory limit: systemd-run does not work');
		enableWorkers('nice');
		setTimeout(() => void startWorkers(retryMs), retryMs).unref();
	}
}

/** Writes the slice and clears it; called once before the agent takes requests. */
export async function prepareWorkers(): Promise<void> {
	if (process.getuid?.() !== 0) return;
	holdWorkers(true);
	try {
		const text = sliceFile();
		if ((await readFile(SLICE_FILE, 'utf8').catch(() => '')) !== text) {
			await mkdir('/run/systemd/system', { recursive: true });
			await writeFile(SLICE_FILE, text);
			await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
		}
	} catch (err) {
		log.error({ err }, 'the slice of the background workers could not be written');
	}
	const free = endLeftovers()
		.then(() => startWorkers())
		.then(() => holdWorkers(false));
	// light requests are not kept waiting for a worker that will not end
	await Promise.race([free, delay(LEFTOVER_WAIT_MS, undefined, { ref: false })]);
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
