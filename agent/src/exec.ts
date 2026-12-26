// The only way the agent runs external programs: argv arrays, no shell, clean env,
// a timeout that kills the whole process group, bounded output.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { asWorker, type WorkerOptions } from './worker.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { currentSignal } from './cancel.ts';
import { Lines } from './lines.ts';
import { holdBack, type Flow } from './output-flow.ts';

export type ExecOptions = {
	timeoutMs?: number;
	cwd?: string;
	input?: string;
	env?: Record<string, string>;
	maxOutputBytes?: number;
	/** Heavy work: run as a background worker (worker.ts) that never holds up the server. */
	worker?: WorkerOptions | true;
	/** Ends the command when the caller gives up; defaults to the signal of the op being served. */
	signal?: AbortSignal;
	/** Exit codes that are not failures (e.g. grep's 1). */
	okCodes?: readonly number[];
	/** Tests: a shorter wait than EXEC_STOP_GRACE_MS. */
	graceMs?: number;
};

/** After SIGTERM a command of `exec` has this long to end, then it is killed; then it is let go. */
export const EXEC_STOP_GRACE_MS = 3000;

export type ExecResult = { code: number; stdout: string; stderr: string };

const BASE_ENV: Record<string, string> = {
	PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
	LANG: 'C.UTF-8',
	LC_ALL: 'C.UTF-8',
	HOME: '/root',
	SYSTEMD_COLORS: '0',
	SYSTEMD_PAGER: '',
	SYSTEMD_URLIFY: '0'
};

/** Commands started since the agent started: an idle agent that keeps starting them is seen in it. */
let spawned = 0;
export const spawnCount = (): number => spawned;

export function exec(
	cmd: string,
	args: readonly string[],
	opts: ExecOptions = {}
): Promise<ExecResult> {
	const timeoutMs = opts.timeoutMs ?? 30_000;
	const maxOut = opts.maxOutputBytes ?? 8 * 1024 * 1024;
	const okCodes = opts.okCodes ?? [0];
	const grace = opts.graceMs ?? EXEC_STOP_GRACE_MS;
	const signal = opts.signal ?? currentSignal();
	if (signal?.aborted) return Promise.reject(new AgentError('cancelled', `${cmd} cancelled`));
	let run: ReturnType<typeof asWorker>;
	try {
		run = opts.worker
			? asWorker(cmd, args, opts.worker === true ? {} : opts.worker)
			: { cmd, args };
	} catch (err) {
		if (err instanceof Error) return Promise.reject(err);
		throw err;
	}
	return new Promise((resolve, reject) => {
		spawned++;
		const child = spawn(run.cmd, run.args, {
			cwd: opts.cwd,
			env: { ...BASE_ENV, ...opts.env },
			stdio: ['pipe', 'pipe', 'pipe'],
			detached: true // own process group, so the timeout can kill grandchildren too
		});
		let stdout = '';
		let stderr = '';
		let bytes = 0;
		let settled = false;
		const killGroup = (sig: NodeJS.Signals) => {
			if (child.pid) {
				try {
					process.kill(-child.pid, sig);
				} catch {
					/* already gone */
				}
			}
		};
		/**
		 * Ends the command and settles with `why` once it is gone: SIGTERM, SIGKILL after the grace,
		 * and after as long again whatever the process does (one stuck in the kernel on a dead disk
		 * cannot be killed). A cancelled command used to get SIGTERM alone and count as over at once:
		 * one that ignored it ran on with the lock of its op released, and the next op on the same
		 * folder or container started beside it (audit 2026-12-23).
		 */
		let ending: Error | null = null;
		const stops: NodeJS.Timeout[] = [];
		const end = (why: Error) => {
			if (ending || settled) return;
			ending = why;
			killGroup('SIGTERM');
			stops.push(
				setTimeout(() => {
					killGroup('SIGKILL');
					stops.push(
						setTimeout(() => {
							child.stdout.destroy();
							child.stderr.destroy();
							child.unref();
							finish(why);
						}, grace)
					);
				}, grace)
			);
		};
		const timer = setTimeout(
			() => end(new AgentError('timeout', `${cmd} timed out after ${timeoutMs} ms`)),
			timeoutMs
		);
		const onAbort = () => end(new AgentError('cancelled', `${cmd} cancelled`));
		signal?.addEventListener('abort', onAbort, { once: true });
		const finish = (err: Error | null, res?: ExecResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			for (const t of stops) clearTimeout(t);
			signal?.removeEventListener('abort', onAbort);
			if (err) reject(err);
			else resolve(res!);
		};
		const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
		const collect = (which: 'stdout' | 'stderr') => (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > maxOut) {
				killGroup('SIGKILL');
				finish(
					new AgentError('exec_failed', `${cmd} produced more than ${maxOut} bytes of output`)
				);
				return;
			}
			// a letter of several bytes may come in two pieces: decoded piece by piece it turned into
			// two marks of an unreadable character (audit 2026-12-23)
			if (which === 'stdout') stdout += decoders.stdout.write(chunk);
			else stderr += decoders.stderr.write(chunk);
		};
		child.stdout.on('data', collect('stdout'));
		child.stderr.on('data', collect('stderr'));
		child.on('error', (err) => finish(new AgentError('exec_failed', `${cmd}: ${err.message}`)));
		child.on('close', (code) => {
			// it was ended: gone now, and the reason is the one it was ended for
			if (ending) return finish(ending);
			const c = code ?? -1;
			stdout += decoders.stdout.end();
			stderr += decoders.stderr.end();
			if (okCodes.includes(c)) finish(null, { code: c, stdout, stderr });
			else
				finish(
					new AgentError('exec_failed', `${cmd} exited with ${c}`, {
						code: c,
						stderr: stderr.slice(-4000)
					})
				);
		});
		// a command that ends before it read everything closes the pipe: its exit code is the answer.
		// Without this the error had nobody and ended the agent (audit 2026-12-26)
		child.stdin.on('error', () => undefined);
		if (opts.input !== undefined) child.stdin.end(opts.input);
		else child.stdin.end();
	});
}

/** After SIGTERM a command has this long to end, then it is killed; then it is let go. */
export const EXEC_KILL_GRACE_MS = 5000;

/**
 * Runs a long command line by line; resolves with the exit code, also after a timeout or an abort.
 * `onLine` returning false ends the command (it has said enough). `separator` `\0` reads records a
 * name with a line break in it cannot split (`find -printf '%p\0'`). `onError`: the lines of
 * stderr, apart from the records (without it they are read as records too). Ending it sends
 * SIGTERM, SIGKILL after EXEC_KILL_GRACE_MS, and after as long again the promise resolves with -1
 * whatever the process does (one stuck in the kernel on a dead disk cannot be killed).
 */
/** The longest piece `execLines` holds while it waits for the end of a line. */
export const LINE_MAX = 1024 * 1024;

export function execLines(
	cmd: string,
	args: readonly string[],
	opts: {
		timeoutMs: number;
		/**
		 * Ends the command when it wrote nothing for this long, and rejects with `timeout`: for work
		 * that has no fair limit on its whole time but says how it is getting on.
		 */
		idleMs?: number;
		signal: AbortSignal;
		onLine: (line: string) => boolean | void;
		onError?: (line: string) => void;
		/** Tests: a shorter wait than EXEC_KILL_GRACE_MS. */
		graceMs?: number;
		env?: Record<string, string>;
		worker?: WorkerOptions;
		separator?: '\n' | '\0';
		/** Written to the command's standard input, which is closed after it. */
		input?: string;
		/** Whom the lines go to: the command waits in its write while they have not read them. */
		flow?: Flow;
		/** The longest line in one piece (LINE_MAX): LINE_PIECE where the lines go on as they are. */
		lineMax?: number;
	}
): Promise<number> {
	const sep = opts.separator ?? '\n';
	const grace = opts.graceMs ?? EXEC_KILL_GRACE_MS;
	let run: ReturnType<typeof asWorker>;
	try {
		run = opts.worker ? asWorker(cmd, args, opts.worker) : { cmd, args };
	} catch (err) {
		if (err instanceof Error) return Promise.reject(err);
		throw err;
	}
	return new Promise((resolve, reject) => {
		spawned++;
		const child = spawn(run.cmd, run.args, {
			env: { ...BASE_ENV, ...opts.env },
			stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
			detached: true
		}) as ChildProcessByStdio<Writable | null, Readable, Readable>;
		if (opts.input !== undefined) {
			// a command that ends without reading it must not end the agent with it
			child.stdin?.on('error', () => undefined);
			child.stdin?.end(opts.input);
		}
		let settled = false;
		const timers: NodeJS.Timeout[] = [];
		const signalGroup = (sig: NodeJS.Signals) => {
			try {
				if (child.pid) process.kill(-child.pid, sig);
			} catch {
				/* already gone */
			}
		};
		let killing = false;
		const kill = () => {
			if (killing || settled) return;
			killing = true;
			signalGroup('SIGTERM');
			timers.push(
				setTimeout(() => {
					signalGroup('SIGKILL');
					timers.push(
						setTimeout(() => {
							if (settled) return;
							child.stdout.destroy();
							child.stderr.destroy();
							child.unref();
							settle();
							resolve(-1);
						}, grace)
					);
				}, grace)
			);
		};
		timers.push(setTimeout(kill, opts.timeoutMs));
		let idle: NodeJS.Timeout | undefined;
		let wentQuiet = false;
		const heard = (): void => {
			if (opts.idleMs === undefined || settled) return;
			clearTimeout(idle);
			idle = setTimeout(() => {
				wentQuiet = true;
				kill();
			}, opts.idleMs);
		};
		heard();
		const settle = () => {
			settled = true;
			clearTimeout(idle);
			for (const t of timers) clearTimeout(t);
			opts.signal.removeEventListener('abort', kill);
		};
		opts.signal.addEventListener('abort', kill, { once: true });
		// cancelled between the start of the op and here: the listener would never hear of it, and the
		// command ran to its time limit for nobody
		if (opts.signal.aborted) kill();
		let enough = false;
		const line = (text: string) => {
			if (enough) return;
			if (opts.onLine(text) === false) {
				enough = true;
				kill();
			}
		};
		// a program that never ends its line would fill the memory: handed on in pieces (lines.ts)
		const read = (s: NodeJS.ReadableStream, each: (t: string) => void, by: string) => {
			const lines = new Lines(each, { max: opts.lineMax ?? LINE_MAX, sep: by });
			const wait = opts.flow && holdBack(opts.flow, s);
			s.on('data', (c: Buffer) => {
				heard();
				lines.pushBytes(c);
				wait?.();
			});
			s.on('end', () => lines.end());
		};
		read(child.stdout, line, sep);
		if (opts.onError) {
			const onError = opts.onError;
			read(child.stderr, (t) => t && onError(t), '\n');
		} else read(child.stderr, line, sep);
		child.on('error', (e) => {
			if (settled) return;
			settle();
			reject(new AgentError('exec_failed', `${cmd}: ${e.message}`));
		});
		child.on('close', (code) => {
			if (settled) return;
			settle();
			if (wentQuiet)
				return reject(
					new AgentError(
						'timeout',
						`${cmd}: nothing was written for ${Math.round((opts.idleMs ?? 0) / 60_000)} minutes`
					)
				);
			resolve(code ?? 1);
		});
	});
}
