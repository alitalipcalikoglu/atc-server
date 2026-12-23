// audit 2026-12-23: a step of a deploy was started by programs of root that had the application's
// variables in their environment. Here `nice` and `env` stand in for them (the real ones need root;
// scripts/os-test runs those).
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ dir: '', wraps: true, files: [] as string[] }));
vi.mock('../account-env.ts', async (actual) => {
	const real = await actual<typeof import('../account-env.ts')>();
	return {
		...real,
		writeAccountEnv: async (uid: number, env: Record<string, string>) => {
			const path = await real.writeAccountEnv(uid, env, host.dir);
			host.files.push(path);
			return path;
		}
	};
});
vi.mock('../worker.ts', async (actual) => {
	const real = await actual<typeof import('../worker.ts')>();
	const { setAndRun } = await import('../account-env.ts');
	return {
		...real,
		wrapsWorkers: () => host.wraps,
		markEnv: () => (host.wraps ? { [real.WORKER_MARK]: 'mark-of-the-test' } : {}),
		asWorker: (cmd: string, args: readonly string[], opts: { envFile?: string } = {}) =>
			host.wraps
				? {
						cmd: 'nice',
						args: [
							'-n',
							'0',
							'env',
							'--',
							...(opts.envFile ? setAndRun(opts.envFile, cmd, args) : [cmd, ...args])
						]
					}
				: { cmd, args }
	};
});

import './jobs.ts';
import { callOp } from './op-call.ts';

const NO_LIBRARY = '/nonexistent/atc-test-library.so';
const user = userInfo().username;
beforeAll(async () => {
	host.dir = await mkdtemp(join(tmpdir(), 'atc-job-env-'));
});
afterAll(() => rm(host.dir, { recursive: true, force: true }));

async function job(
	steps: { name: string; cmd: string; args: string[] }[],
	env: Record<string, string>
) {
	const lines: { step: string; stream: string; line: string }[] = [];
	const result = await callOp(
		'job.runSteps',
		{
			lockKey: `env-test-${Math.random()}`,
			user,
			cwd: host.dir,
			env,
			path: [],
			steps: steps.map((s) => ({ ...s, timeoutMs: 20_000, okCodes: [0] })),
			stopOnError: true
		},
		(event, data) => {
			if (event === 'log') lines.push(data as (typeof lines)[number]);
		}
	);
	return { result, lines };
}

describe('the variables of an application in the steps of a job', () => {
	it('reach each step and none of the programs in front of it', async () => {
		host.wraps = true;
		host.files = [];
		const { result, lines } = await job(
			[
				{ name: 'true', cmd: '/bin/true', args: [] },
				{
					name: 'show',
					cmd: 'bash',
					args: ['-c', 'unset LD_PRELOAD; echo "got:$APP_SECRET:$ATC_BACKGROUND_WORKER:$HOME"']
				}
			],
			{ LD_PRELOAD: NO_LIBRARY, APP_SECRET: 'hunter2 secret' }
		);
		expect(result.ok).toBe(true);
		const complaints = (step: string) =>
			lines.filter((l) => l.step === step && l.stream === 'err' && l.line.includes('LD_PRELOAD'));
		// the loader complains in every program that has the variable: `true` alone, not the two
		// in front of it
		expect(complaints('true')).toHaveLength(1);
		expect(complaints('show')).toHaveLength(1);
		// the step has them all, and the mark by which a later agent finds what this one left
		expect(lines.map((l) => l.line)).toContain(`got:hunter2 secret:mark-of-the-test:${host.dir}`);
		// one file for the job, gone with it
		expect(host.files).toHaveLength(1);
		expect(await readdir(host.dir)).toEqual([]);
	});

	it('are cleared away when a step fails or the job is refused', async () => {
		host.wraps = true;
		host.files = [];
		const { result } = await job([{ name: 'fails', cmd: 'false', args: [] }], { A: '1' });
		expect(result.ok).toBe(false);
		expect(host.files).toHaveLength(1);
		expect(await readdir(host.dir)).toEqual([]);
	});

	it('go straight to the step where no program stands in front of it', async () => {
		host.wraps = false;
		host.files = [];
		const { result, lines } = await job(
			[{ name: 'show', cmd: 'sh', args: ['-c', 'echo "got:$APP_SECRET"'] }],
			{ APP_SECRET: 'direct' }
		);
		expect(result.ok).toBe(true);
		expect(lines.map((l) => l.line)).toContain('got:direct');
		expect(host.files).toEqual([]);
	});
});
