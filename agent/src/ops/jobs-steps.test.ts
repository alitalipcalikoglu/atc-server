// The steps of a job: how one ends, and what holds the lock of its key.
import { userInfo } from 'node:os';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { endScope, lockHeld, runStep } from './jobs.ts';
import { getOp } from './registry.ts';
import { WORKER_SLICE } from '../worker.ts';

const me = userInfo();
let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'steps-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const step = (script: string, timeoutMs = 30_000) => ({
	name: 'build',
	cmd: 'sh',
	args: ['-c', script],
	timeoutMs,
	okCodes: [0]
});
const run = (script: string, signal = new AbortController().signal, timeoutMs?: number) => {
	const lines: string[] = [];
	const done = runStep(step(script, timeoutMs), {
		uid: me.uid,
		gid: me.gid,
		cwd: dir,
		env: { PATH: '/usr/bin:/bin' },
		signal,
		pipeGraceMs: 300,
		onLine: (_stream, line) => lines.push(line)
	});
	return { done, lines };
};

// audit 2026-12-23: a program the step left behind in a session of its own held the output open.
// The step never ended, and the app could not be deployed again until the agent was restarted
describe('a step whose script leaves a program running', () => {
	it('ends when its own process does, with what that wrote', async () => {
		const pidFile = join(dir, 'pid');
		const started = Date.now();
		const { done, lines } = run(
			`setsid sh -c 'echo $$ > ${pidFile}; sleep 60' & echo built; exit 0`
		);
		await expect(done).resolves.toMatchObject({ name: 'build', code: 0, status: 'ok' });
		expect(Date.now() - started).toBeLessThan(5000);
		expect(lines).toEqual(['built']);
		const left = Number(await readFile(pidFile, 'utf8'));
		// outside a scope (as here) the program itself cannot be reached: it is ended by hand
		expect(alive(left)).toBe(true);
		process.kill(left, 'SIGKILL');
	});

	it('ends at its time limit and at a cancel as well', async () => {
		const timed = run(`setsid sleep 60 & sleep 60`, undefined, 200);
		const stop = new AbortController();
		const cancelled = run(`setsid sleep 60 & sleep 60`, stop.signal);
		setTimeout(() => stop.abort(), 200);
		await expect(timed.done).resolves.toMatchObject({ status: 'timeout' });
		await expect(cancelled.done).resolves.toMatchObject({ status: 'failed' });
		expect(cancelled.lines).toContain('cancelled');
	}, 15_000);

	it('keeps reading a step that ends in the ordinary way to its last line', async () => {
		const { done, lines } = run('echo one; echo two >&2; printf three; exit 3');
		await expect(done).resolves.toMatchObject({ code: 3, status: 'failed' });
		expect(lines.sort()).toEqual(['one', 'three', 'two']);
	});

	it('starts nothing when it was cancelled before it began', async () => {
		const stop = new AbortController();
		stop.abort();
		const marker = join(dir, 'ran');
		const { done, lines } = run(`touch ${marker}`, stop.signal);
		await expect(done).resolves.toMatchObject({ code: null, status: 'failed' });
		expect(lines).toEqual(['cancelled']);
		await expect(readFile(marker)).rejects.toThrow();
	});

	it('has nothing to end where the scope went with the step', async () => {
		expect(await endScope('atc-step-none.scope', dir)).toBe(false);
	});

	// found by the system test (two of ten servers): systemd removes the scope of a step a moment
	// after its last program ended, and the folder that was still there counted as "left running"
	it('has nothing to end in a scope that is empty and about to go', async () => {
		const scope = join(dir, 'system.slice', WORKER_SLICE, 'atc-step-done.scope');
		await mkdir(scope, { recursive: true });
		await writeFile(join(scope, 'cgroup.procs'), '');
		expect(await endScope('atc-step-done.scope', dir)).toBe(false);
		// no list of programs to read: nothing can be said to run
		await rm(join(scope, 'cgroup.procs'));
		expect(await endScope('atc-step-done.scope', dir)).toBe(false);
	});
});

describe('the lock of a job', () => {
	const op = getOp('job.runSteps')!;
	const call = (lockKey: string, script: string, signal = new AbortController().signal) =>
		op.handler(
			op.params.parse({
				lockKey,
				user: me.username,
				cwd: dir,
				path: [],
				env: {},
				steps: [{ name: 'only', cmd: 'sh', args: ['-c', script], timeoutMs: 30_000 }],
				stopOnError: true
			}) as never,
			{ id: 't', emit: () => {}, signal }
		) as Promise<{ ok: boolean; steps: { status: string }[] }>;

	// the lock was taken two waits after the check: two requests that came together both started
	it('is held from the first moment: of two requests that come together one is refused', async () => {
		const both = await Promise.allSettled([call('k1', 'sleep 0.3'), call('k1', 'sleep 0.3')]);
		expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
		const refused = both.find((r) => r.status === 'rejected');
		expect(refused?.reason).toMatchObject({ code: 'conflict' });
		expect(lockHeld('k1')).toBe(false);
	});

	it('is let go of when the preparation fails', async () => {
		const bad = op.handler(
			op.params.parse({
				lockKey: 'k2',
				user: 'no-such-user-atc',
				cwd: dir,
				path: [],
				env: {},
				steps: [{ name: 'only', cmd: 'true', args: [], timeoutMs: 1000 }],
				stopOnError: true
			}) as never,
			{ id: 't', emit: () => {}, signal: new AbortController().signal }
		);
		await expect(bad).rejects.toMatchObject({ code: 'not_found' });
		expect(lockHeld('k2')).toBe(false);
	});

	// the listener was added without a look at the signal: a cancel before it was lost
	it('runs no step of a job that was cancelled while it prepared', async () => {
		const stop = new AbortController();
		stop.abort();
		const marker = join(dir, 'ran');
		const r = await call('k3', `touch ${marker}`, stop.signal);
		expect(r.ok).toBe(false);
		await expect(readFile(marker)).rejects.toThrow();
		expect(lockHeld('k3')).toBe(false);
	});
});
