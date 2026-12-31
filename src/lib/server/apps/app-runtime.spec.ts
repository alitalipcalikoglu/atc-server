import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
import {
	aggregateProcesses,
	appAction,
	appLogs,
	appProcesses,
	entryName,
	installRuntime,
	listRuntimes,
	runningOn,
	runningOnPhp,
	usesRuntime,
	type AppProcess
} from './app-runtime.js';
import { agent } from '#lib/server/agent/client.js';
import { startFakeApp } from '#lib/server/agent/stand-ins-testing.js';
import { getJob, resetJobs } from '#lib/server/platform/jobs.js';
import { parseLsRemote } from '#lib/server/apps/deploy-steps.js';

const processOf = async (id: string) => (await appProcesses([id])).get(id);

describe('app runtime', () => {
	afterEach(() => {
		resetJobs();
	});

	// regression: only the saved choice was looked at before a version was removed; an app
	// whose choice had changed without a restart still ran the old one
	it('knows which processes run on a Node version', async () => {
		const bin = '/opt/atc-server/runtimes/node-v22.11.0-linux-arm64/bin/node';
		expect(usesRuntime(bin, 'v22.11.0')).toBe(true);
		expect(usesRuntime(bin, 'v22.11.1')).toBe(false);
		expect(usesRuntime(bin, 'v2.11.0')).toBe(false);
		expect(usesRuntime('/opt/atc-server/runtime/node/bin/node', 'v22.11.0')).toBe(false);
		expect(usesRuntime(null, 'v22.11.0')).toBe(false);
		await startFakeApp('app-runs-old');
		expect(await runningOn('v26.15.0')).toContain('app-runs-old');
		expect(await runningOn('v20.1.0')).toEqual([]);
	});

	// regression: a PHP version was removed under an app whose choice had changed without a restart
	it('knows which processes run on a PHP version', async () => {
		await startFakeApp('app-php-old');
		const list = await agent.call('pm2.list', {});
		const [first] = list.processes;
		vi.spyOn(agent, 'call').mockResolvedValueOnce({
			...list,
			processes: [{ ...first, php: '8.3' }]
		});
		expect(await runningOnPhp('8.3')).toEqual([first.name]);
		expect(await runningOnPhp('8.2')).toEqual([]);
	});

	it('tracks process state through actions', async () => {
		expect(await processOf('shop')).toBeNull();
		await startFakeApp('app-shop');
		expect((await processOf('shop'))?.status).toBe('online');
		await appAction({ id: 'shop' }, 'stop');
		expect((await processOf('shop'))?.status).toBe('stopped');
		expect((await appLogs({ id: 'shop' })).out[0]).toContain('app-shop');
		await appAction({ id: 'shop' }, 'delete');
		expect(await processOf('shop')).toBeNull();
	});

	it('installs a runtime as a job', async () => {
		const job = installRuntime('v24.11.0');
		await new Promise((r) => setTimeout(r, 10));
		expect(getJob(job.id)?.status).toBe('ok');
		expect((await listRuntimes()).map((r) => r.version)).toContain('v24.11.0');
	});
});

describe('parseLsRemote', () => {
	it('returns the first commit hash', () => {
		expect(parseLsRemote('0123456789abcdef0123456789abcdef01234567\trefs/heads/main\n')).toBe(
			'0123456789abcdef0123456789abcdef01234567'
		);
		expect(parseLsRemote('')).toBeNull();
	});
});

describe('aggregateProcesses', () => {
	const proc = (name: string, status: string, memoryBytes: number): AppProcess => ({
		name,
		status,
		pid: status === 'online' ? 4242 : null,
		pmId: 0,
		uptimeMs: null,
		unstableRestarts: 0,
		cpuPct: 0,
		execMode: 'fork',
		instances: 1,
		cwd: null,
		script: null,
		user: name,
		interpreter: null,
		outLog: null,
		errLog: null,
		version: null,
		scheduled: false,
		memoryBytes,
		restarts: 2
	});
	it('sums the entries and takes the worst status', () => {
		expect(aggregateProcesses([])).toBeNull();
		const one = proc('app-x', 'online', 10);
		expect(aggregateProcesses([one])).toBe(one);
		const all = aggregateProcesses([
			proc('app-x:web', 'online', 10),
			proc('app-x:worker', 'stopped', 5)
		])!;
		expect(all).toMatchObject({ status: 'stopped', memoryBytes: 15, restarts: 4, pid: 4242 });
		expect(
			aggregateProcesses([proc('app-x:web', 'errored', 1), proc('app-x:worker', 'stopped', 1)])!
				.status
		).toBe('errored');
	});
	it('names the entry of a process', () => {
		expect(entryName('x', 'app-x')).toBeNull();
		expect(entryName('x', 'app-x:worker')).toBe('worker');
	});
});
