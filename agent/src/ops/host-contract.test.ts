// The accounts and the pm2 processes of the browser tests' stand-in, held to the agent: the same
// steps go to both, and what is refused, with which code, and what an accepted step answers have to
// be the same (before: the stand-in wrote over an account that was there and answered "ok"
// for a process nobody had). The agent's side runs its own operations on a system that keeps its
// accounts and processes in memory and refuses as useradd, userdel and pm2 do.
import { describe, expect, it, vi } from 'vitest';

type Proc = { name: string; pm_id: number; pid: number; pm2_env: Record<string, unknown> };
const host = vi.hoisted(() => ({
	passwd: 'root:x:0:0:root:/root:/bin/bash\n',
	uid: 2001,
	procs: [
		{ name: 'shop', pm_id: 0, pid: 4242, pm2_env: { status: 'online', exec_mode: 'fork_mode' } }
	] as Proc[]
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		readFile: (path: string, ...rest: never[]) =>
			path === '/etc/passwd' ? Promise.resolve(host.passwd) : real.readFile(path, ...rest)
	};
});
vi.mock('../exec.ts', async () => {
	const { AgentError } = await import('../../../src/lib/shared/agent/protocol.ts');
	return {
		exec: (cmd: string, args: string[]) => {
			const name = args.at(-1) ?? '';
			const known = host.passwd.includes(`\n${name}:`);
			if (cmd === 'useradd') {
				const id = host.uid++;
				const after = (flag: string) => args[args.indexOf(flag) + 1];
				host.passwd += `${name}:x:${id}:${id}::${after('--home-dir')}:${after('--shell')}\n`;
			}
			if (cmd === 'userdel') {
				if (!known)
					return Promise.reject(
						new AgentError('exec_failed', `userdel: user '${name}' does not exist`)
					);
				host.passwd = host.passwd.replace(new RegExp(`^${name}:.*\n`, 'm'), '');
			}
			return Promise.resolve({ code: cmd === 'pkill' ? 1 : 0, stdout: 'active\n', stderr: '' });
		}
	};
});
vi.mock('../pm2-saved.ts', async (actual) => ({
	...(await actual<typeof import('../pm2-saved.ts')>()),
	saveList: () => Promise.resolve()
}));
vi.mock('./quota.ts', () => ({ dropQuota: () => Promise.resolve(true) }));
vi.mock('./ssh.ts', () => ({ keepSomebodyIn: () => Promise.resolve() }));
vi.mock('node:module', async (actual) => {
	const real = await actual<typeof import('node:module')>();
	type Done = (err: unknown, value?: unknown) => void;
	const of = (name: string) => host.procs.filter((p) => p.name === name);
	const act = (work: (name: string) => void) => (name: string, a: Done | object, b?: Done) => {
		const done = b ?? (a as Done);
		if (of(name).length === 0) return done(new Error('process or namespace not found'));
		work(name);
		done(null);
	};
	const to = (status: string, pid: number) => (name: string) => {
		for (const p of of(name)) {
			p.pid = pid;
			p.pm2_env.status = status;
		}
	};
	const pm2 = {
		connect: (...args: unknown[]) => (args.at(-1) as Done)(null),
		disconnect: () => undefined,
		list: (done: Done) => done(null, host.procs),
		describe: (name: string, done: Done) => done(null, of(name)),
		Client: {
			executeRemote: (_m: string, _p: object, done: Done) => done(null, host.procs)
		},
		stop: act(to('stopped', 0)),
		restart: act(to('online', 4242)),
		reload: act(to('online', 4242)),
		delete: act((name) => (host.procs = host.procs.filter((p) => p.name !== name)))
	};
	return {
		...real,
		createRequire: (from: string) => {
			const require = real.createRequire(from);
			return Object.assign(
				(id: string) => (id === 'pm2' ? pm2 : (require(id) as unknown)),
				require
			);
		}
	};
});

import { handleApps } from '../../../e2e/fake-apps.ts';
import { handleHost } from '../../../e2e/fake-host.ts';
import { fakeAgent as security } from '../../../src/lib/server/security/security-fake.ts';
import type { OpName } from '../../../src/lib/shared/agent/ops.ts';
import { callOp } from './op-call.ts';
import './pm2.ts';
import './users.ts';

const shop = { name: 'app-shop', home: '/srv/apps/shop', shell: '/usr/sbin/nologin', system: true };
const nobody = { ...shop, name: 'app-none' };
type Step = [op: OpName, params: Record<string, unknown>, show: (answer: never) => unknown];
type Users = { users: { name: string; home: string; shell: string }[] };
type Procs = { processes: { name: string; status: string; pid: number | null }[] };
const ok = (a: { ok: boolean }) => a.ok;
const ids = (a: { uid: number; gid: number }) => a.uid > 0 && a.gid === a.uid;
const ours = (a: Users) =>
	a.users.filter((u) => u.name.startsWith('app-')).map((u) => [u.name, u.home, u.shell]);
const procs = (a: Procs) => a.processes.map((p) => [p.name, p.status, p.pid]);
const steps: Step[] = [
	['users.create', shop, ids],
	['users.create', shop, ids],
	['users.create', { ...shop, name: 'caddy' }, ids],
	['users.create', { ...shop, name: 'app-blog', home: '/srv/apps/blog' }, ids],
	['users.list', {}, ours],
	['users.delete', { name: 'app-shop', removeHome: false }, ok],
	['users.delete', { name: 'app-shop', removeHome: false }, ok],
	['users.delete', { name: nobody.name, removeHome: false }, ok],
	['users.delete', { name: 'root', removeHome: false }, ok],
	['users.list', {}, ours],
	['pm2.list', {}, procs],
	['pm2.describe', { name: 'shop' }, procs],
	['pm2.describe', { name: 'none' }, procs],
	['pm2.action', { name: 'shop', action: 'stop' }, procs],
	['pm2.action', { name: 'shop', action: 'restart' }, procs],
	['pm2.action', { name: 'none', action: 'stop' }, procs],
	['pm2.action', { name: 'none', action: 'delete' }, procs],
	['pm2.action', { name: 'shop', action: 'delete' }, procs],
	['pm2.action', { name: 'shop', action: 'restart' }, procs],
	['pm2.list', {}, procs]
];

async function answer(run: () => unknown, show: Step[2]): Promise<string> {
	try {
		return JSON.stringify(show((await run()) as never));
	} catch (e) {
		return `refused: ${String((e as { code?: unknown }).code)}`;
	}
}

describe('the stand-in for accounts and processes', () => {
	it('answers every step as the agent does', async () => {
		handleApps('pm2.start', { name: 'shop', script: 'server.js' }, () => undefined);
		const other = (op: OpName, params: Record<string, unknown>) =>
			op.startsWith('users.') ? security.call(op, params) : handleApps(op, params, () => undefined);
		const agent: string[] = [];
		const standIn: string[] = [];
		for (const [op, params, show] of steps) {
			const line = `${op} ${JSON.stringify(params)}: `;
			agent.push(line + (await answer(() => callOp(op, params as never), show)));
			standIn.push(line + (await answer(() => other(op, params), show)));
		}
		expect(standIn).toEqual(agent);
		// the steps reach what they are for: some are refused, each for its own reason
		const codes = agent.map((l) => /refused: (\w+)$/.exec(l)?.[1]).filter(Boolean);
		expect(new Set(codes)).toEqual(new Set(['conflict', 'forbidden', 'exec_failed', 'not_found']));
	});
});

// the agent's own refusals of a disk need a mount; the stand-in keeps the two a page can meet
describe('the stand-in for remote disks', () => {
	const call = (op: string, p: Record<string, unknown>) => handleHost(op, p, () => undefined);
	it('refuses a new disk under a name that is taken, and to reconnect one that is not there', () => {
		const disk = { name: 'nas', host: 'nas.test' };
		expect(call('remotedisk.apply', { disk, create: true })).toEqual({ ok: true });
		expect(() => call('remotedisk.apply', { disk, create: true })).toThrow(/already exists/);
		expect(call('remotedisk.apply', { disk, create: false })).toEqual({ ok: true });
		expect(() => call('remotedisk.reconnect', { name: 'none' })).toThrow(/no such disk/);
	});
});
