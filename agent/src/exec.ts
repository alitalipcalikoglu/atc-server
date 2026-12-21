// The only way the agent runs external programs: argv arrays, no shell, clean env,
// a timeout that kills the whole process group, bounded output.
import { spawn } from 'node:child_process';
import { asWorker, type WorkerOptions } from './worker.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { currentSignal } from './cancel.ts';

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
};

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

export function exec(
	cmd: string,
	args: readonly string[],
	opts: ExecOptions = {}
): Promise<ExecResult> {
	const timeoutMs = opts.timeoutMs ?? 30_000;
	const maxOut = opts.maxOutputBytes ?? 8 * 1024 * 1024;
	const okCodes = opts.okCodes ?? [0];
	const signal = opts.signal ?? currentSignal();
	if (signal?.aborted) return Promise.reject(new AgentError('cancelled', `${cmd} cancelled`));
	const run = opts.worker
		? asWorker(cmd, args, opts.worker === true ? {} : opts.worker)
		: { cmd, args };
	return new Promise((resolve, reject) => {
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
		const timer = setTimeout(() => {
			killGroup('SIGTERM');
			setTimeout(() => killGroup('SIGKILL'), 3000).unref();
			finish(new AgentError('timeout', `${cmd} timed out after ${timeoutMs} ms`));
		}, timeoutMs);
		const onAbort = () => {
			killGroup('SIGTERM');
			finish(new AgentError('cancelled', `${cmd} cancelled`));
		};
		signal?.addEventListener('abort', onAbort, { once: true });
		const finish = (err: Error | null, res?: ExecResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			if (err) reject(err);
			else resolve(res!);
		};
		const collect = (which: 'stdout' | 'stderr') => (chunk: Buffer) => {
			bytes += chunk.length;
			if (bytes > maxOut) {
				killGroup('SIGKILL');
				finish(
					new AgentError('exec_failed', `${cmd} produced more than ${maxOut} bytes of output`)
				);
				return;
			}
			if (which === 'stdout') stdout += chunk.toString('utf8');
			else stderr += chunk.toString('utf8');
		};
		child.stdout.on('data', collect('stdout'));
		child.stderr.on('data', collect('stderr'));
		child.on('error', (err) => finish(new AgentError('exec_failed', `${cmd}: ${err.message}`)));
		child.on('close', (code) => {
			const c = code ?? -1;
			if (okCodes.includes(c)) finish(null, { code: c, stdout, stderr });
			else
				finish(
					new AgentError('exec_failed', `${cmd} exited with ${c}`, {
						code: c,
						stderr: stderr.slice(-4000)
					})
				);
		});
		if (opts.input !== undefined) child.stdin.end(opts.input);
		else child.stdin.end();
	});
}

/**
 * Runs a long command line by line; resolves with the exit code, also after a timeout or an abort.
 * `onLine` returning false ends the command (it has said enough). `separator` `\0` reads records a
 * name with a line break in it cannot split (`find -printf '%p\0'`).
 */
export function execLines(
	cmd: string,
	args: readonly string[],
	opts: {
		timeoutMs: number;
		signal: AbortSignal;
		onLine: (line: string) => boolean | void;
		env?: Record<string, string>;
		worker?: WorkerOptions;
		separator?: '\n' | '\0';
	}
): Promise<number> {
	const sep = opts.separator ?? '\n';
	const run = opts.worker ? asWorker(cmd, args, opts.worker) : { cmd, args };
	return new Promise((resolve, reject) => {
		const child = spawn(run.cmd, run.args, {
			env: { ...BASE_ENV, ...opts.env },
			stdio: ['ignore', 'pipe', 'pipe'],
			detached: true
		});
		const kill = () => {
			try {
				if (child.pid) process.kill(-child.pid, 'SIGTERM');
			} catch {
				/* already gone */
			}
		};
		const timer = setTimeout(kill, opts.timeoutMs);
		const settle = () => {
			clearTimeout(timer);
			opts.signal.removeEventListener('abort', kill);
		};
		opts.signal.addEventListener('abort', kill, { once: true });
		let enough = false;
		const line = (text: string) => {
			if (enough) return;
			if (opts.onLine(sep === '\n' ? text.replace(/\r$/, '') : text) === false) {
				enough = true;
				kill();
			}
		};
		for (const s of [child.stdout, child.stderr]) {
			let buf = '';
			s.setEncoding('utf8');
			s.on('data', (c: string) => {
				buf += c;
				let nl: number;
				while ((nl = buf.indexOf(sep)) >= 0) {
					line(buf.slice(0, nl));
					buf = buf.slice(nl + 1);
				}
			});
			s.on('end', () => buf && line(buf));
		}
		child.on('error', (e) => {
			settle();
			reject(new AgentError('exec_failed', `${cmd}: ${e.message}`));
		});
		child.on('close', (code) => {
			settle();
			resolve(code ?? 1);
		});
	});
}
