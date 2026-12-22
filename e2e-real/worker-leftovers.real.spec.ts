// Workers of an agent that is gone, on the real systemd: one that ignores SIGTERM in the workers'
// slice. A stop that gives up leaves it running; the agent must see it, end it and only then call
// the slice free. Every worker in the slice ends with it, so nothing heavy may run meanwhile.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { exec } from '../agent/src/exec.js';
import { asWorker, enableWorkers, WORKER_SLICE, workerCommand } from '../agent/src/worker.js';
import { endLeftovers, markedWorkers, workersAlive } from '../agent/src/worker-process.js';

const ready = existsSync('/run/systemd/system') && process.getuid?.() === 0;
if (!ready) console.warn('worker-leftovers.real: skipped, it needs root and systemd');

describe.skipIf(!ready)('workers of an agent that is gone', () => {
	it('are found and ended, also one that does not listen', async () => {
		expect(await workersAlive()).toBe(false);
		const { cmd, args } = workerCommand('bash', ['-c', 'trap "" TERM; while :; do sleep 1; done']);
		const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
		const gone = new Promise((done) => child.once('close', done));
		await vi.waitFor(async () => expect(await workersAlive()).toBe(true), { timeout: 10_000 });
		// the shell must have set its trap before the stop
		await new Promise((r) => setTimeout(r, 1000));
		let kills = 0;
		await endLeftovers({
			stop: () => exec('systemctl', ['stop', WORKER_SLICE], { timeoutMs: 2000 }),
			kill: () => (kills++, exec('systemctl', ['kill', '--signal=SIGKILL', WORKER_SLICE])),
			alive: () => workersAlive(),
			pause: () => new Promise((r) => setTimeout(r, 500))
		});
		expect(kills).toBeGreaterThan(0);
		await gone;
		expect(await workersAlive()).toBe(false);

		// one that ran without systemd-run: in no slice, known by its mark (review)
		enableWorkers('nice');
		const outside = asWorker('bash', ['-c', 'trap "" TERM; while :; do sleep 1; done']);
		enableWorkers('plain');
		const stray = spawn(outside.cmd, outside.args, { stdio: 'ignore', detached: true });
		const strayGone = new Promise((done) => stray.once('close', done));
		await vi.waitFor(async () => expect((await markedWorkers()).length).toBeGreaterThan(0), {
			timeout: 10_000
		});
		await endLeftovers();
		await strayGone;
		expect(await markedWorkers()).toEqual([]);
		// the slice takes new work again
		const again = workerCommand('true', []);
		await exec(again.cmd, again.args);
	}, 60_000);
});
