// Workers of an agent that is gone, on the real systemd: one that ignores SIGTERM in the workers'
// slice. A stop that gives up leaves it running; the agent must see it, end it and only then call
// the slice free. Every worker in the slice ends with it, so nothing heavy may run meanwhile.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { exec } from '../agent/src/exec.js';
import {
	asWorker,
	enableWorkers,
	markWorkers,
	WORKER_MARK,
	WORKER_SLICE,
	workerCommand
} from '../agent/src/worker.js';
import {
	endLeftovers,
	leftoverSteps,
	leftoverUnits,
	strayWorkers,
	workersAlive
} from '../agent/src/worker-process.js';
import { needs } from './lib.js';

const ready = existsSync('/run/systemd/system') && process.getuid?.() === 0;
needs(ready, 'worker-leftovers.real: skipped, it needs root and systemd');

describe.skipIf(!ready)('workers of an agent that is gone', () => {
	it('are found and ended, also one that does not listen', async () => {
		expect(await workersAlive()).toBe(false);
		const { cmd, args } = workerCommand('bash', ['-c', 'trap "" TERM; while :; do sleep 1; done']);
		const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
		const gone = new Promise((done) => child.once('close', done));
		await vi.waitFor(async () => expect(await workersAlive()).toBe(true), { timeout: 10_000 });
		// the shell must have set its trap before the stop
		await new Promise((r) => setTimeout(r, 1000));
		// audit 2026-12-23: a service in the same slice (a scheduled task of before 1.62.5) is not a
		// worker: it used to be ended with them at every start of the agent
		const task = `atc-real-task-${process.pid}.service`;
		await exec('systemd-run', [
			`--unit=${task}`,
			`--slice=${WORKER_SLICE}`,
			'--quiet',
			'sleep',
			'120'
		]);
		const active = async () =>
			(await exec('systemctl', ['is-active', task], { okCodes: [0, 3, 4] })).stdout.trim();
		expect(await active()).toBe('active');
		let kills = 0;
		try {
			await endLeftovers({
				stop: async () =>
					exec('systemctl', ['stop', ...(await leftoverUnits())], { timeoutMs: 2000 }),
				kill: async () => (
					kills++,
					exec('systemctl', ['kill', '--signal=SIGKILL', ...(await leftoverUnits())])
				),
				alive: () => workersAlive(),
				pause: () => new Promise((r) => setTimeout(r, 500))
			});
			expect(kills).toBeGreaterThan(0);
			await gone;
			expect(await workersAlive()).toBe(false);
			expect(await leftoverUnits()).toEqual([]);
			expect(await active()).toBe('active');
		} finally {
			await exec('systemctl', ['stop', task], { okCodes: [0, 5] }).catch(() => undefined);
		}

		// one that ran without systemd-run: in no slice, known by its mark (review)
		const mark = randomBytes(32).toString('hex');
		markWorkers(mark);
		enableWorkers('nice');
		const outside = asWorker('bash', ['-c', 'trap "" TERM; while :; do sleep 1; done']);
		enableWorkers('plain');
		const stray = spawn(outside.cmd, outside.args, { stdio: 'ignore', detached: true });
		const strayGone = new Promise((done) => stray.once('close', done));
		// the same mark in a service of its own: not the agent's, so not one of them (review)
		const unit = `atc-real-test-mark-${process.pid}`;
		await exec('systemd-run', [
			...['--quiet', '--collect', `--unit=${unit}`, `--setenv=${WORKER_MARK}=${mark}`],
			...['sleep', '60']
		]);
		await vi.waitFor(async () => expect(await strayWorkers({ marks: [mark] })).not.toEqual([]), {
			timeout: 10_000
		});
		await endLeftovers(leftoverSteps([mark]));
		await strayGone;
		expect(await strayWorkers({ marks: [mark] })).toEqual([]);
		expect((await exec('systemctl', ['is-active', unit])).stdout.trim()).toBe('active');
		await exec('systemctl', ['stop', unit]);
		// the slice takes new work again
		const again = workerCommand('true', []);
		await exec(again.cmd, again.args);
	}, 60_000);
});
