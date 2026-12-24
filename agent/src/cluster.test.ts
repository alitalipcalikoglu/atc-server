import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
	childrenOf,
	keptReadings,
	pm2Launch,
	RUNNER,
	runnerInstances,
	withInstances
} from './cluster.ts';
import { toProcess } from './ops/pm2.ts';

const app = {
	script: '/srv/apps/shop/current/server.js',
	args: ['a'],
	nodeArgs: ['--max-old-space-size=200']
};

describe('apps in several instances', () => {
	// regression (audit): pm2's cluster mode ran the app's node options as root
	it('starts the runner, with the options as data', () => {
		const p = pm2Launch({ ...app, instances: 3, execMode: 'cluster', maxMemoryRestart: '300M' });
		expect(p).toEqual({
			script: RUNNER,
			args: [app.script, 'a'],
			node_args: [],
			env: {
				ATC_CLUSTER_INSTANCES: '3',
				ATC_CLUSTER_NODE_ARGS: '["--max-old-space-size=200"]',
				ATC_CLUSTER_MAX_BYTES: String(300 * 1024 * 1024)
			}
		});
	});

	it('starts a single process as it is', () => {
		const p = pm2Launch({ ...app, instances: 1, execMode: 'fork', maxMemoryRestart: '300M' });
		expect(p).toEqual({
			script: app.script,
			args: ['a'],
			node_args: app.nodeArgs,
			env: {},
			max_memory_restart: '300M'
		});
	});

	it('is read back as the app, not as the runner', () => {
		const env = {
			status: 'online',
			exec_mode: 'fork_mode',
			instances: 1,
			pm_exec_path: RUNNER,
			args: [app.script, 'a'],
			ATC_CLUSTER_INSTANCES: '3'
		};
		expect(toProcess({ name: 'app-shop', pm_id: 1, pm2_env: env })).toMatchObject({
			execMode: 'cluster',
			instances: 3,
			script: app.script
		});
		// a variable of that name does not make another process a runner
		expect(runnerInstances({ ...env, pm_exec_path: app.script })).toBeNull();
	});

	it('counts the memory of the instances', async () => {
		const shell = spawn('/bin/sh', ['-c', 'sleep 30 & sleep 30 & wait'], { detached: true });
		try {
			await expect.poll(async () => (await childrenOf(shell.pid!)).length).toBe(2);
			const process = toProcess({ name: 'x', pm_id: 1, pid: shell.pid, monit: { memory: 10 } });
			// what runs below a process counts for it, whether it is the runner or npm
			const [all] = await withInstances([process]);
			expect(process.memoryBytes).toBe(10);
			expect(all!.memoryBytes).toBeGreaterThan(100_000);
		} finally {
			globalThis.process.kill(-shell.pid!, 'SIGKILL');
		}
	});
});

// audit 2026-12-23: on a server with one app the readings of ended processes were kept for ever
describe('the readings the next look compares with', () => {
	const at = (ms: number) => ({ ticks: 1, at: ms });
	it('are replaced by a whole list', () => {
		const kept = keptReadings(new Map([[1, at(0)]]), new Map([[2, at(5)]]), true, 10);
		expect([...kept.keys()]).toEqual([2]);
	});
	it('are added to by the list of one app, without what was not read for ten minutes', () => {
		const old = new Map([
			[1, at(0)],
			[2, at(500_000)],
			[3, at(590_000)]
		]);
		const kept = keptReadings(old, new Map([[3, at(650_000)]]), false, 650_000);
		expect([...kept.keys()].sort()).toEqual([2, 3]);
		expect(kept.get(3)?.at).toBe(650_000);
	});
});
