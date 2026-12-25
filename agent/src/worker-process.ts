// Starts the background workers (worker.ts) and runs whole operations in a process of their own.
// Copying in this process would share its few file threads: one dead network disk could then stop
// every other request. The same bundle is started again with `--worker <op>` instead.
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { exec, EXEC_KILL_GRACE_MS } from './exec.ts';
import { log } from './log.ts';
import { getOp, type OpContext } from './ops/registry.ts';
import {
	asWorker,
	enableWorkers,
	holdWorkers,
	keepArguments,
	markWorkers,
	sliceFile,
	TASK_SLICE,
	WORKER_MARK,
	WORKER_SLICE,
	workerCommand
} from './worker.ts';
import { clearAccountEnvs } from './account-env.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { isOpName, type OpName } from '../../src/lib/shared/agent/ops.ts';
import { sweepRunFolders } from './run-sweep.ts';

/** Operations that move data inside Node instead of a child command. */
export const WORKER_OPS: ReadonlySet<OpName> = new Set<OpName>([
	'fs.chmodTree',
	'fs.transfer',
	'sqlite.copies',
	'sqlite.putBack'
]);
const SLICE_DIR = '/run/systemd/system';
/** The slices and what each is for (its description). */
const SLICES: readonly (readonly [string, string])[] = [
	[WORKER_SLICE, 'background work'],
	[TASK_SLICE, 'scheduled tasks']
];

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

/**
 * The workers in the slice that still have a process: the scopes `systemd-run` made for them. What
 * else runs there is not a worker and is left alone: until 1.62.5 the scheduled tasks were services
 * of this slice, and one that was running when the panel was updated is still in it. Null where the
 * control groups cannot be read this way (no cgroup v2): systemd is asked about the slice instead.
 */
export async function workerScopes(root = CGROUPS): Promise<string[] | null> {
	const slice = `${root}/system.slice/${WORKER_SLICE}`;
	let names: string[];
	try {
		names = await readdir(slice);
	} catch (err) {
		const unified = await access(`${root}/cgroup.controllers`).then(
			() => true,
			() => false
		);
		// no such slice: nothing in it
		return unified && (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
	}
	const alive: string[] = [];
	for (const name of names) {
		if (!/^[A-Za-z0-9@_.:\\-]+\.scope$/.test(name)) continue;
		const events = await readFile(`${slice}/${name}/cgroup.events`, 'utf8').catch(() => '');
		if (/^populated 1$/m.test(events)) alive.push(name);
	}
	return alive;
}

/** Whether a worker of the slice still lives, whatever systemd thinks of its unit. */
export async function workersAlive(root = CGROUPS): Promise<boolean> {
	const scopes = await workerScopes(root);
	if (scopes !== null) return scopes.length > 0;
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

/** Where 1.59.0 kept a random mark. */
const MARK_FILE = '/run/atc-server/worker-mark';
/**
 * The mark of this server's workers since its last start: worked out, not kept, so there is nothing
 * to lose. Review: a mark that could not be written down was gone with the agent, and the next one did
 * not know the workers. It is no secret and needs none: only together with the agent's own control
 * group does it make a process a worker, and only root puts one there.
 */
export async function workerMark(proc = '/proc', machine = '/etc/machine-id'): Promise<string> {
	const id = (file: string) => readFile(file, 'utf8').catch(() => '');
	const [boot, host] = await Promise.all([id(`${proc}/sys/kernel/random/boot_id`), id(machine)]);
	return createHash('sha256').update(`atc worker\n${host.trim()}\n${boot.trim()}`).digest('hex');
}
/**
 * Every mark a worker of an earlier agent may carry: today's, the kept one of 1.59.0 and the fixed
 * one of 1.57.0 and 1.58.0. An update restarts the agent, and its workers live on (review).
 */
export async function knownMarks(file = MARK_FILE): Promise<string[]> {
	const kept = (await readFile(file, 'utf8').catch(() => '')).trim();
	return [await workerMark(), ...(/^[0-9a-f]{64}$/.test(kept) ? [kept] : []), '1'];
}

/** One process, not only its number: another one may get the number once it is gone. */
export type Stray = { pid: number; started: string };
type ProcOptions = { marks: readonly string[]; proc?: string; self?: number };

/** The control group systemd put a process in (its own line: version 2, or version 1's by name). */
const groupOf = async (proc: string, pid: number | string): Promise<string | null> =>
	/^(?:0::|\d+:name=systemd:)(.+)$/m.exec(
		await readFile(`${proc}/${pid}/cgroup`, 'utf8').catch(() => '')
	)?.[1] ?? null;
/** When it started, in ticks since the system did; its name may hold spaces and brackets. */
const startOf = async (proc: string, pid: number | string): Promise<string | null> => {
	const text = await readFile(`${proc}/${pid}/stat`, 'utf8').catch(() => '');
	return text.slice(text.lastIndexOf(')') + 2).split(' ')[19] ?? null;
};
async function strayAt(
	pid: number,
	group: string,
	{ marks, proc = '/proc' }: ProcOptions
): Promise<Stray | null> {
	const started = await startOf(proc, pid);
	if (!started || (await groupOf(proc, pid)) !== group) return null;
	const env = await readFile(`${proc}/${pid}/environ`, 'utf8').catch(() => '');
	const mark = env.split('\0').find((v) => v.startsWith(`${WORKER_MARK}=`));
	if (!mark || !marks.includes(mark.slice(WORKER_MARK.length + 1))) return null;
	// the same one from the first look to the last
	return (await startOf(proc, pid)) === started ? { pid, started } : null;
}

/**
 * Workers that ran without systemd-run. Two things make a process one: it is in the control group of
 * the agent's own service, where systemd leaves what the last agent started and nobody else can put
 * anything, and it carries a worker's mark, which a shell opened in the panel does not. Review: a
 * mark alone could have been anybody's.
 */
export async function strayWorkers(o: ProcOptions): Promise<Stray[]> {
	const { proc = '/proc', self = process.pid } = o;
	const group = await groupOf(proc, self);
	if (!group) return [];
	const found: Stray[] = [];
	for (const name of await readdir(proc)) {
		if (!/^\d+$/.test(name) || Number(name) === self) continue;
		const stray = await strayAt(Number(name), group, o);
		if (stray) found.push(stray);
	}
	return found;
}
/** Each is looked at again right before its signal: its number may belong to another by now. */
export async function signalStrays(
	strays: readonly Stray[],
	signal: NodeJS.Signals,
	o: ProcOptions,
	send: (pid: number, signal: NodeJS.Signals) => void = (pid, s) => void process.kill(pid, s)
): Promise<void> {
	const group = await groupOf(o.proc ?? '/proc', o.self ?? process.pid);
	for (const { pid, started } of group ? strays : []) {
		if ((await strayAt(pid, group!, o))?.started !== started) continue;
		try {
			send(pid, signal);
		} catch {
			/* gone */
		}
	}
}

/**
 * What of the slice is ended: the scopes of the workers, never the slice with all that is in it.
 * The whole slice only where its scopes cannot be listed.
 */
export const leftoverUnits = async (root = CGROUPS): Promise<string[]> =>
	(await workerScopes(root)) ?? [WORKER_SLICE];

/** How long the start of the agent waits for the old workers before it takes requests without them. */
export const LEFTOVER_WAIT_MS = 15_000;

type LeftoverSteps = {
	stop: () => Promise<unknown>;
	kill: () => Promise<unknown>;
	alive: () => Promise<boolean>;
	pause: (ms?: number) => Promise<unknown>;
};
export function leftoverSteps(marks: readonly string[]): LeftoverSteps {
	const strays = () => strayWorkers({ marks });
	const signal = async (s: NodeJS.Signals) => signalStrays(await strays(), s, { marks });
	return {
		stop: async () => {
			await signal('SIGTERM');
			const units = await leftoverUnits();
			return units.length > 0 && exec('systemctl', ['stop', ...units], { timeoutMs: 45_000 });
		},
		kill: async () => {
			await signal('SIGKILL');
			const units = await leftoverUnits();
			return units.length > 0 && exec('systemctl', ['kill', '--signal=SIGKILL', ...units]);
		},
		alive: async () => (await strays()).length > 0 || (await workersAlive()),
		pause: (ms = 1000) => delay(ms, undefined, { ref: false })
	};
}

/**
 * Ends the workers of an agent that is gone: nobody reads what they say, and the new agent's locks
 * know nothing of them. Resolves when none is left. Review: a stop that failed or took too long was
 * only logged, and new work began beside the old. One stuck in the kernel (a dead network disk)
 * cannot be killed; it is waited for as long as it takes.
 */
export async function endLeftovers(steps: LeftoverSteps): Promise<void> {
	for (let round = 0; ; round++) {
		// asked to end in the first rounds only: what did not listen then is killed, not asked again
		if (round < ASKING_ROUNDS)
			await steps.stop().catch((err: unknown) => {
				if (round === 0) log.warn({ err }, 'could not stop the workers of the previous agent');
			});
		// no answer is not "none left"; what was just asked to end gets a moment (restic takes its
		// lock away)
		const looks = round < ASKING_ROUNDS ? 5 : 1;
		for (let look = 0; look < looks; look++) {
			if (!(await steps.alive().catch(() => true))) return;
			if (look < looks - 1) await steps.pause();
		}
		if (round === 0) log.warn('workers of the previous agent still run; heavy work waits');
		await steps.kill().catch(() => undefined);
		await steps.pause(leftoverWait(round));
	}
}
/** Rounds in which the workers of the previous agent are asked to end before they are killed. */
const ASKING_ROUNDS = 3;
/**
 * The wait after a round: 1 s, doubled up to a minute. One that cannot be killed was looked for
 * every few seconds for as long as it lived, with a walk over /proc each time (audit 2026-12-23).
 */
export const leftoverWait = (round: number): number => Math.min(1000 * 2 ** round, 60_000);

const RETRY_MS = 5 * 60_000;
/** What systemd says the slice may use: `MemoryMax=<bytes>`, or `infinity` without a limit. */
const sliceLimit = async (): Promise<string> =>
	(await exec('systemctl', ['show', WORKER_SLICE, '-p', 'MemoryMax'], { timeoutMs: 15_000 }))
		.stdout;
/** Whether that answer names a limit. */
export const hasMemoryMax = (out: string): boolean => /^MemoryMax=[1-9]\d*$/m.test(out.trim());
/** Limits for heavy work; without them it goes on at the lowest priority and they are tried again. */
export async function startWorkers(
	retryMs = RETRY_MS,
	limitOf: () => Promise<string> = sliceLimit
): Promise<void> {
	try {
		await chooseExpansion();
		// A scope in the slice is limited only when systemd has the limit of the slice: its file
		// may not have been written, or systemd not have read it. The panel was told "limited" all
		// the same (audit 2026-12-23). Asked of systemd itself, and read once more when it is not
		// there: a file written at an earlier start that systemd never loaded is found here.
		if (!hasMemoryMax(await limitOf())) {
			await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
			if (!hasMemoryMax(await limitOf()))
				throw new Error(`systemd has no memory limit for ${WORKER_SLICE}`);
		}
		enableWorkers('scope');
	} catch (err) {
		// stopping all heavy work would stop the backups too: the panel tells the admin instead
		log.error({ err }, 'heavy work has no memory limit');
		enableWorkers('nice');
		setTimeout(() => void startWorkers(retryMs, limitOf), retryMs).unref();
	}
}

/** Writes the slice and clears it; called once before the agent takes requests. */
export async function prepareWorkers(): Promise<void> {
	if (process.getuid?.() !== 0) return;
	holdWorkers(true);
	try {
		let changed = false;
		for (const [slice, what] of SLICES) {
			const text = sliceFile(what);
			if ((await readFile(`${SLICE_DIR}/${slice}`, 'utf8').catch(() => '')) === text) continue;
			await mkdir(SLICE_DIR, { recursive: true });
			await writeFile(`${SLICE_DIR}/${slice}`, text);
			changed = true;
		}
		if (changed) await exec('systemctl', ['daemon-reload'], { timeoutMs: 60_000 });
	} catch (err) {
		log.error({ err }, 'the slice of the background workers could not be written');
	}
	markWorkers(await workerMark());
	await clearAccountEnvs();
	const free = endLeftovers(leftoverSteps(await knownMarks()))
		// nobody reads a password from them any more (run-sweep.ts)
		.then(() => sweepRunFolders())
		.then(
			(folders) =>
				folders.length > 0 && log.info({ folders }, 'work folders of the previous agent removed'),
			(err: unknown) => log.error({ err }, 'work folders of the previous agent not removed')
		)
		.then(() => startWorkers())
		.then(() => holdWorkers(false));
	// light requests are not kept waiting for a worker that will not end
	await Promise.race([free, delay(LEFTOVER_WAIT_MS, undefined, { ref: false })]);
}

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
		let buf = '';
		const send = (signal: NodeJS.Signals) => {
			try {
				if (child.pid) process.kill(-child.pid, signal);
			} catch {
				/* gone */
			}
		};
		let kill: NodeJS.Timeout | undefined;
		// one that does not end on SIGTERM is killed: its end is what frees the lock of the op
		const stop = () => {
			send('SIGTERM');
			kill = setTimeout(() => send('SIGKILL'), EXEC_KILL_GRACE_MS);
			kill.unref();
		};
		ctx.signal.addEventListener('abort', stop, { once: true });
		if (ctx.signal.aborted) stop();
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (c: string) => {
			buf += c;
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				if (!line.startsWith('{')) continue;
				let msg: Reply;
				try {
					msg = JSON.parse(line) as Reply;
				} catch {
					// no line of the worker's own: thrown here it left a listener and ended the agent
					continue;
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
			}
		});
		child.on('error', (e) => reject(new AgentError('exec_failed', `${op}: ${e.message}`)));
		child.on('close', (code, signal) => {
			clearTimeout(kill);
			ctx.signal.removeEventListener('abort', stop);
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
