// regression: twelve operations of pm2 and three tests, all of helpers. Here the operations
// are called as the panel calls them, against a pm2 that keeps its processes in a list and a
// systemctl that only answers.
import { mkdirSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Proc = { name: string; pm_id: number; pid: number; pm2_env: Record<string, unknown> };
const home = vi.hoisted(() => {
	process.env.PM2_HOME = `${process.env.TMPDIR ?? '/tmp'}/atc-pm2-handlers-${process.pid}`;
	return process.env.PM2_HOME;
});
const pm2 = vi.hoisted(() => ({
	list: [] as Proc[],
	calls: [] as string[],
	unit: 'active',
	fail: null as null | { on: string; error: unknown },
	hang: null as null | string
}));
vi.mock('node:module', async (actual) => {
	const real = await actual<typeof import('node:module')>();
	const step =
		(name: string, work: (...args: never[]) => unknown = () => undefined) =>
		(...args: unknown[]) => {
			const cb = args.pop() as (err: unknown, value?: unknown) => void;
			pm2.calls.push([name, ...args.filter((a) => typeof a === 'string')].join(' '));
			if (pm2.hang === name) return;
			if (pm2.fail?.on === name) return cb(pm2.fail.error);
			cb(null, (work as (...a: unknown[]) => unknown)(...args));
		};
	const named = (name: string) => pm2.list.filter((p) => p.name === name);
	const fake = {
		connect: step('connect'),
		disconnect: () => void pm2.calls.push('disconnect'),
		list: step('list', () => pm2.list),
		describe: step('describe', (name: string) => named(name)),
		stop: step('stop', (name: string) => {
			for (const p of named(name)) Object.assign(p, { pid: 0 }, (p.pm2_env.status = 'stopped'));
		}),
		restart: step('restart'),
		reload: step('reload'),
		delete: step('delete', (name: string) => {
			pm2.list = pm2.list.filter((p) => p.name !== name);
		}),
		Client: { executeRemote: step('dump', () => pm2.list) },
		flush: step('flush')
	};
	return {
		...real,
		createRequire: (from: string) => {
			const require = real.createRequire(from);
			return Object.assign(
				(id: string) => (id === 'pm2' ? fake : (require(id) as unknown)),
				require
			);
		}
	};
});
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[]) => {
		pm2.calls.push(`${cmd} ${args.join(' ')}`);
		return Promise.resolve({
			code: pm2.unit === 'active' ? 0 : 3,
			stdout: `${pm2.unit}\n`,
			stderr: ''
		});
	}
}));

const { callOp } = await import('./op-call.ts');
const { resetConnection } = await import('../pm2-client.ts');
await import('./pm2.ts');

const proc = (name: string, status = 'online', id = 0): Proc => ({
	name,
	pm_id: id,
	pid: status === 'online' ? 4000 + id : 0,
	pm2_env: { status, restart_time: 2, pm_cwd: `/srv/${name}`, exec_mode: 'fork_mode' }
});
const asked = (what: string) => pm2.calls.filter((c) => c.startsWith(what));

beforeAll(() => mkdirSync(home, { recursive: true }));
afterAll(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => {
	resetConnection();
	pm2.list = [proc('shop', 'online', 0), proc('blog', 'stopped', 1)];
	pm2.calls = [];
	pm2.unit = 'active';
	pm2.fail = null;
	pm2.hang = null;
});

describe('the list of pm2', () => {
	it('gives every process as the panel shows it, over one connection', async () => {
		const { processes } = await callOp('pm2.list', {});
		expect(processes).toMatchObject([
			{
				name: 'shop',
				status: 'online',
				pid: 4000,
				restarts: 2,
				cwd: '/srv/shop',
				execMode: 'fork'
			},
			{ name: 'blog', status: 'stopped', pid: null, uptimeMs: null }
		]);
		await callOp('pm2.list', {});
		expect(asked('connect')).toHaveLength(1);
	});

	it('describes one app, and none for a name pm2 does not know', async () => {
		expect((await callOp('pm2.describe', { name: 'shop' })).processes).toHaveLength(1);
		expect((await callOp('pm2.describe', { name: 'none' })).processes).toEqual([]);
	});

	it('says that pm2 is not running, without trying to attach to it', async () => {
		pm2.unit = 'inactive';
		await expect(callOp('pm2.list', {})).rejects.toMatchObject({ code: 'conflict' });
		expect(asked('connect')).toEqual([]);
	});
});

describe('actions on an app', () => {
	it('stops it, saves the list for the next start of pm2, and answers how it is now', async () => {
		const r = await callOp('pm2.action', { name: 'shop', action: 'stop' });
		expect(r.processes).toMatchObject([{ name: 'shop', status: 'stopped', pid: null }]);
		expect(pm2.calls.filter((c) => !c.startsWith('systemctl') && c !== 'connect')).toEqual([
			'stop shop',
			'dump getMonitorData',
			'describe shop'
		]);
	});

	it('removes it from pm2 and answers no process', async () => {
		const r = await callOp('pm2.action', { name: 'blog', action: 'delete' });
		expect(r).toEqual({ ok: true, processes: [] });
		expect(pm2.list.map((p) => p.name)).toEqual(['shop']);
		expect(asked('dump')).toHaveLength(1);
	});

	it('a name pm2 does not know is "not found"; any other refusal is pm2’s own words', async () => {
		pm2.fail = { on: 'restart', error: new Error('process or namespace not found') };
		await expect(callOp('pm2.action', { name: 'none', action: 'restart' })).rejects.toMatchObject({
			code: 'not_found'
		});
		// pm2 hands some errors over as a list
		pm2.fail = { on: 'restart', error: [new Error('script exited')] };
		await expect(callOp('pm2.action', { name: 'shop', action: 'restart' })).rejects.toMatchObject({
			code: 'exec_failed',
			message: 'pm2: script exited'
		});
		// nothing was saved of an action that failed
		expect(asked('dump')).toEqual([]);
	});

	it('gives up on a pm2 that does not answer and attaches anew the next time', async () => {
		vi.useFakeTimers();
		try {
			pm2.hang = 'flush';
			const flushed = callOp('pm2.flush', { name: 'shop' });
			const refused = expect(flushed).rejects.toMatchObject({ code: 'timeout' });
			await vi.advanceTimersByTimeAsync(31_000);
			await refused;
		} finally {
			vi.useRealTimers();
		}
		expect(asked('disconnect')).toHaveLength(1);
		pm2.hang = null;
		await expect(callOp('pm2.flush', { name: 'shop' })).resolves.toEqual({ ok: true });
		expect(asked('connect')).toHaveLength(2);
	});

	it('saves the list on request', async () => {
		await expect(callOp('pm2.save', {})).resolves.toEqual({ ok: true });
		expect(asked('dump')).toHaveLength(1);
	});
});
