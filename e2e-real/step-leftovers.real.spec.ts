// A step of a job on the real systemd: its script leaves a program behind in a session of its own.
// The step must end when its own process does, and the program must be gone with the step's scope
// (agent/src/ops/jobs.ts). Root and systemd; the scope is one of the workers' slice.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runStep } from '../agent/src/ops/jobs.js';
import { enableWorkers } from '../agent/src/worker.js';
import { chooseExpansion } from '../agent/src/worker-process.js';
import { needs } from './lib.js';

const ready = existsSync('/run/systemd/system') && process.getuid?.() === 0;
needs(ready, 'step-leftovers.real: skipped, it needs root and systemd');

const alive = (pid: number): boolean => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe.skipIf(!ready)('a step that leaves a program running', () => {
	it('ends with its own process, and the program is ended with its scope', async () => {
		const dir = await mkdtemp('/run/atc-real-step-');
		await chooseExpansion();
		enableWorkers('scope');
		try {
			const pidFile = join(dir, 'pid');
			const lines: string[] = [];
			const started = Date.now();
			const result = await runStep(
				{
					name: 'build',
					cmd: 'sh',
					args: ['-c', `setsid sh -c 'echo $$ > ${pidFile}; sleep 600' & sleep 1; echo built`],
					timeoutMs: 60_000,
					okCodes: [0]
				},
				{
					uid: 0,
					gid: 0,
					cwd: dir,
					env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin' },
					signal: new AbortController().signal,
					onLine: (_stream, line) => lines.push(line)
				}
			);
			expect(result).toMatchObject({ code: 0, status: 'ok' });
			// not the ten minutes of what it left behind
			expect(Date.now() - started).toBeLessThan(20_000);
			expect(lines).toContain('built');
			expect(lines).toContain('programs the step left running were ended');
			const left = Number(await readFile(pidFile, 'utf8'));
			expect(left).toBeGreaterThan(1);
			expect(alive(left)).toBe(false);
		} finally {
			enableWorkers('plain');
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);
});
