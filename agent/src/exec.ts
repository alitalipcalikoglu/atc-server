// The only way the agent runs external programs: argv arrays, no shell, clean env,
// a timeout that kills the whole process group, bounded output.
import { spawn } from 'node:child_process';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

export type ExecOptions = {
	timeoutMs?: number;
	cwd?: string;
	input?: string;
	env?: Record<string, string>;
	maxOutputBytes?: number;
	/** Exit codes that are not failures (e.g. grep's 1). */
	okCodes?: readonly number[];
};

export type ExecResult = { code: number; stdout: string; stderr: string };

const BASE_ENV: Record<string, string> = {
	PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
	LANG: 'C.UTF-8',
	LC_ALL: 'C.UTF-8',
	HOME: '/root',
	DEBIAN_FRONTEND: 'noninteractive',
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
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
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
		const finish = (err: Error | null, res?: ExecResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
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
