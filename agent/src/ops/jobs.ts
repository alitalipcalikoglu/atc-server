// Ordered command steps run as a unix user with a clean environment; one lock per working directory so
// two deploys of the same checkout never overlap. Output streams line by line to the caller.
import { spawn } from 'node:child_process';
import { defineOp, type OpContext } from './registry.ts';
import { rm } from 'node:fs/promises';
import { asWorker, markEnv, wrapsWorkers } from '../worker.ts';
import { ROOT_ENV, writeAccountEnv } from '../account-env.ts';
import { resolveGroup, resolveUser } from './fs.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { LINE_READ, Lines } from '../lines.ts';
import { gapLine, holdBack, LineMeter, type Flow } from '../output-flow.ts';

type StepLine = { stream: 'out' | 'err' | 'sys'; line: string };

type Running = { controller: AbortController; startedAt: number };
const locks = new Map<string, Running>();

export function lockHeld(key: string): boolean {
	return locks.has(key);
}

type Step = {
	name: string;
	cmd: string;
	args: string[];
	cwd?: string;
	timeoutMs: number;
	okCodes: number[];
};
type StepResult = {
	name: string;
	code: number | null;
	ms: number;
	status: 'ok' | 'failed' | 'skipped' | 'timeout';
};

export function baseEnv(user: string, home: string, extraPath: string[]): Record<string, string> {
	return {
		PATH: [...extraPath, '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
		HOME: home,
		USER: user,
		LOGNAME: user,
		SHELL: '/bin/bash',
		LANG: 'C.UTF-8',
		LC_ALL: 'C.UTF-8',
		TERM: 'dumb',
		CI: 'true',
		NODE_ENV: 'production',
		NPM_CONFIG_FUND: 'false',
		NPM_CONFIG_AUDIT: 'false',
		NPM_CONFIG_UPDATE_NOTIFIER: 'false',
		GIT_TERMINAL_PROMPT: '0'
	};
}

/** What the log shows as the command; a panel script of many lines is shown by its step name. */
export function commandLine(step: Pick<Step, 'name' | 'cmd' | 'args'>): string {
	const line = [step.cmd, ...step.args].join(' ');
	return line.includes('\n') ? `$ ${step.name}` : `$ ${line}`;
}

function runStep(
	step: Step,
	opts: {
		uid: number;
		gid: number;
		cwd: string;
		env: Record<string, string>;
		/** `env` in a file for the account, where programs of root start the step. */
		envFile?: string;
		signal: AbortSignal;
		onLine: (stream: 'out' | 'err', line: string) => void;
		/** Whom the output goes to: the step waits in its write while they have not read it. */
		flow?: Flow;
	}
): Promise<StepResult> {
	return new Promise((resolve) => {
		const started = Date.now();
		let status: StepResult['status'] = 'ok';
		let child: ReturnType<typeof spawn>;
		// a build may use every free processor, but never at the cost of the running services
		const run = asWorker(step.cmd, step.args, {
			quiet: false,
			uid: opts.uid,
			gid: opts.gid,
			envFile: opts.envFile
		});
		const own = run.cmd === step.cmd ? { uid: opts.uid, gid: opts.gid } : {};
		try {
			child = spawn(run.cmd, run.args, {
				cwd: step.cwd ?? opts.cwd,
				// none of the application's variables for the programs of root in front of the step
				env: opts.envFile === undefined ? opts.env : ROOT_ENV,
				...own,
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: true
			});
		} catch (e) {
			opts.onLine('err', `spawn failed: ${(e as Error).message}`);
			return resolve({ name: step.name, code: null, ms: Date.now() - started, status: 'failed' });
		}
		const killGroup = (sig: NodeJS.Signals) => {
			if (child.pid) {
				try {
					process.kill(-child.pid, sig);
				} catch {
					/* gone */
				}
			}
		};
		const timer = setTimeout(() => {
			status = 'timeout';
			killGroup('SIGTERM');
			setTimeout(() => killGroup('SIGKILL'), 5000).unref();
		}, step.timeoutMs);
		const onAbort = () => {
			status = 'failed';
			opts.onLine('err', 'cancelled');
			killGroup('SIGTERM');
			setTimeout(() => killGroup('SIGKILL'), 3000).unref();
		};
		opts.signal.addEventListener('abort', onAbort, { once: true });
		const pipe = (stream: NodeJS.ReadableStream | null, which: 'out' | 'err') => {
			if (!stream) return;
			// the panel may read the lines of a step: whole up to LINE_READ, and only `\n` ends one
			const lines = new Lines((line) => opts.onLine(which, line), { max: LINE_READ });
			const wait = opts.flow && holdBack(opts.flow, stream);
			stream.on('data', (c: Buffer) => {
				lines.pushBytes(c);
				wait?.();
			});
			stream.on('end', () => lines.end());
		};
		pipe(child.stdout, 'out');
		pipe(child.stderr, 'err');
		child.on('error', (e) => {
			opts.onLine('err', `${step.cmd}: ${e.message}`);
			status = 'failed';
		});
		child.on('close', (code, signal) => {
			clearTimeout(timer);
			// nobody here sends SIGKILL without saying so: the kernel ended it at the memory limit
			if (signal === 'SIGKILL' && status === 'ok')
				opts.onLine('err', 'killed: the step needed more memory than background work may use');
			opts.signal.removeEventListener('abort', onAbort);
			if (status === 'ok' && !step.okCodes.includes(code ?? -1)) status = 'failed';
			resolve({ name: step.name, code, ms: Date.now() - started, status });
		});
	});
}

defineOp('job.runSteps', async (p, ctx: OpContext) => {
	if (locks.has(p.lockKey))
		throw new AgentError('conflict', `a job is already running for ${p.lockKey}`);
	const uid = await resolveUser(p.user);
	const gid = await resolveGroup(p.user);
	const controller = new AbortController();
	locks.set(p.lockKey, { controller, startedAt: Date.now() });
	ctx.signal.addEventListener('abort', () => controller.abort(), { once: true });
	const env = { ...baseEnv(p.user, p.cwd, p.path), ...p.env };
	const results: StepResult[] = [];
	let ok = true;
	let envFile: string | undefined;
	try {
		if (wrapsWorkers()) envFile = await writeAccountEnv(uid, { ...env, ...markEnv() });
		for (const step of p.steps) {
			if (!ok && p.stopOnError) {
				results.push({ name: step.name, code: null, ms: 0, status: 'skipped' });
				ctx.emit('progress', { step: step.name, status: 'skipped' });
				continue;
			}
			ctx.emit('progress', { step: step.name, status: 'running' });
			ctx.emit('log', {
				step: step.name,
				stream: 'sys',
				line: commandLine(step)
			});
			const say = (l: StepLine) => ctx.emit('log', { step: step.name, ...l });
			// output for people is measured (output-flow.ts); a caller that reads it gets every line
			const meter =
				p.output === 'log'
					? new LineMeter<StepLine>(say, (n) => ({ stream: 'sys', line: gapLine(n) }))
					: null;
			const r = await runStep(step, {
				uid,
				gid,
				cwd: p.cwd,
				env,
				envFile,
				signal: controller.signal,
				flow: { backlog: ctx.backlog, onDrain: ctx.onDrain, signal: controller.signal },
				onLine: (stream, line) => (meter ? meter.push({ stream, line }) : say({ stream, line }))
			});
			meter?.flush();
			results.push(r);
			ctx.emit('progress', { step: step.name, status: r.status, code: r.code, ms: r.ms });
			if (r.status !== 'ok') ok = false;
			if (controller.signal.aborted) break;
		}
	} finally {
		locks.delete(p.lockKey);
		if (envFile) await rm(envFile, { force: true }).catch(() => undefined);
	}
	return { ok, steps: results };
});

defineOp('job.cancel', ({ lockKey }) => {
	const r = locks.get(lockKey);
	if (r) r.controller.abort();
	return Promise.resolve({ ok: true as const, cancelled: !!r });
});
