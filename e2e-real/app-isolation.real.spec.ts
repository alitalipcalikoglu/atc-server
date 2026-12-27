// What a hosted app can reach, on the installed agent and its root pm2: no code of the app runs as
// root, its log folder cannot point elsewhere, other accounts cannot read it, and it goes on answering
// while its instances are replaced. Root only; everything it makes is removed at the end.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agent } from '#lib/server/agent/client.js';
import { SOCKET, needs } from './lib.js';

const ready = process.getuid?.() === 0 && existsSync(SOCKET);
needs(ready, `app-isolation.real: skipped, it needs root and the agent socket ${SOCKET}`);

const user = 'app-atc-real-test';
const dir = '/srv/apps/atc-real-test';
const victim = '/root/atc-real-test-victim';
const port = 39417;
const as = (cmd: string) =>
	execFileSync('runuser', ['-u', user, '--', 'sh', '-c', cmd], { encoding: 'utf8', stdio: 'pipe' });

const start = (over: Record<string, unknown> = {}) =>
	agent.call(
		'pm2.start',
		{
			name: user,
			script: `${dir}/current/server.cjs`,
			cwd: `${dir}/current`,
			user,
			// this checkout's own Node may be in a home folder the app cannot enter
			interpreter: '/opt/atc-server/runtime/node/bin/node',
			args: [],
			nodeArgs: ['--require', `${dir}/current/preload.cjs`],
			env: { PORT: String(port), uid: '0', gid: '0', NODE_OPTIONS: '--no-warnings' },
			instances: 2,
			execMode: 'cluster',
			logDir: `${dir}/logs`,
			killTimeoutMs: 5000,
			replace: true,
			autorestart: true,
			...over
		},
		{ timeoutMs: 120_000 }
	);

const ask = () =>
	fetch(`http://127.0.0.1:${port}/`).then(
		(r) => r.json() as Promise<{ uid: number; pid: number }>,
		() => null
	);
/** The pids that answer, once `n` different ones do. */
async function pids(n: number): Promise<number[]> {
	const seen = new Set<number>();
	await expect
		.poll(
			async () => {
				const a = await ask();
				if (a) seen.add(a.pid);
				return seen.size;
			},
			{ timeout: 20_000, interval: 50 }
		)
		.toBeGreaterThanOrEqual(n);
	return [...seen];
}

describe.skipIf(!ready)('a hosted app on the real agent', () => {
	let uid = 0;
	beforeAll(async () => {
		const made = await agent.call('users.create', {
			name: user,
			home: dir,
			shell: '/usr/sbin/nologin',
			system: true
		});
		uid = made.uid;
		// a folder as versions before 1.33.1 left it: owned by the app
		for (const d of ['', 'logs', 'releases/1', 'shared', 'uploads'])
			mkdirSync(join(dir, d), { recursive: true });
		writeFileSync(
			join(dir, 'releases/1/preload.cjs'),
			`require('node:fs').appendFileSync('${dir}/releases/1/uids', process.getuid() + '\\n');`
		);
		writeFileSync(
			join(dir, 'releases/1/server.cjs'),
			`console.log('started');
			require('node:http').createServer((q, r) => { r.setHeader('connection', 'close');
				r.end(JSON.stringify({ uid: process.getuid(), pid: process.pid })); }).listen(process.env.PORT, '127.0.0.1');`
		);
		execFileSync('chown', ['-R', `${user}:${user}`, dir]);
		as(`ln -sfn ${dir}/releases/1 ${dir}/current`);
		writeFileSync(victim, 'safe');
	});
	afterAll(async () => {
		await agent.call('pm2.action', { name: user, action: 'delete' }).catch(() => undefined);
		await agent.call('users.delete', { name: user, removeHome: false }).catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		rmSync(victim, { force: true });
	});

	it('runs no code of the app as root, whatever its options and variables say', async () => {
		as(`rm -rf ${dir}/logs && mkdir ${dir}/logs && ln -s ${victim} ${dir}/logs/out.log`);
		const r = await start();
		expect(r.processes[0]).toMatchObject({ execMode: 'cluster', instances: 2 });
		await pids(2);
		expect((await ask())!.uid).toBe(uid);
		const uids = new Set(readFileSync(`${dir}/releases/1/uids`, 'utf8').trim().split('\n'));
		expect([...uids]).toEqual([String(uid)]);
		expect(readFileSync(victim, 'utf8')).toBe('safe');
	});

	it('keeps the log folder out of the reach of the app', async () => {
		for (const cmd of [
			`mv ${dir}/logs ${dir}/x`,
			`rm -f ${dir}/logs/out.log`,
			`ln -s ${victim} ${dir}/logs/new.log`
		])
			expect(() => as(cmd), cmd).toThrow();
		expect(lstatSync(dir).uid).toBe(0);
		// what an app does in its own folder still works
		as(
			`cd ${dir} && mkdir .npm && echo a > shared/a && ln -sfn releases/1 current.new && mv -T current.new current`
		);
		expect(() =>
			execFileSync('runuser', ['-u', 'nobody', '--', 'ls', dir], { stdio: 'pipe' })
		).toThrow();
		await expect.poll(() => readFileSync(`${dir}/logs/out.log`, 'utf8')).toContain('started');
	});

	it('replaces the instances while the app goes on answering', async () => {
		const before = await pids(2);
		let refused = 0;
		let over = false;
		const load = (async () => {
			// a connection made in the moment an instance closes may be reset: a proxy asks again
			while (!over) if (!(await ask()) && !(await ask())) refused++;
		})();
		await agent.call('pm2.action', { name: user, action: 'reload' }, { timeoutMs: 120_000 });
		over = true;
		await load;
		expect(refused).toBe(0);
		expect((await pids(2)).filter((p) => before.includes(p))).toEqual([]);
		const [p] = (await agent.call('pm2.describe', { name: user })).processes;
		expect(p.memoryBytes).toBeGreaterThan(80 * 1024 * 1024);
	});

	// regression: all apps shared one allowance of processes and one share of the processor
	it('keeps an app that only starts processes from holding up the others', async () => {
		const groupOf = (pid: number) => readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim();
		const [pid] = await pids(2);
		await expect
			.poll(() => groupOf(pid), { timeout: 30_000, interval: 500 })
			.toMatch(new RegExp(`/pm2-root\\.service/app-${uid}$`));
		const other = 'app-atc-real-bomb';
		const home = '/srv/apps/atc-real-bomb';
		const made = await agent.call('users.create', {
			name: other,
			home,
			shell: '/usr/sbin/nologin',
			system: true
		});
		try {
			mkdirSync(`${home}/logs`, { recursive: true });
			// every one of them keeps the processor busy
			writeFileSync(
				`${home}/bomb.cjs`,
				`const { spawn } = require('node:child_process');
				setInterval(() => { for (let i = 0; i < 50; i++) spawn('sh', ['-c', 'while :; do :; done']).on('error', () => {}); }, 100);`
			);
			await start({
				name: other,
				script: `${home}/bomb.cjs`,
				cwd: home,
				user: other,
				nodeArgs: [],
				env: {},
				instances: 1,
				execMode: 'fork',
				logDir: `${home}/logs`
			});
			const count = () =>
				Number(
					execFileSync('ps', ['-L', '-U', String(made.uid), '-o', 'pid='])
						.toString()
						.split('\n').length
				);
			await expect.poll(count, { timeout: 60_000, interval: 1000 }).toBeGreaterThan(300);
			// the other app answers, and the panel's agent does
			const began = performance.now();
			for (let i = 0; i < 10; i++) expect(await ask()).not.toBeNull();
			expect((performance.now() - began) / 10).toBeLessThan(1000);
			await agent.call('agent.ping', {}, { timeoutMs: 10_000 });
			await new Promise((r) => setTimeout(r, 5000));
			expect(count()).toBeLessThanOrEqual(2100);
			expect(await ask()).not.toBeNull();
		} finally {
			// all at once: ended one by one they are started again meanwhile
			writeFileSync(
				`/sys/fs/cgroup/system.slice/pm2-root.service/app-${made.uid}/cgroup.kill`,
				'1'
			);
			await agent.call('pm2.action', { name: other, action: 'delete' }).catch(() => undefined);
			execFileSync('sh', ['-c', `pkill -KILL -u ${other} || true`]);
			await agent.call('users.delete', { name: other, removeHome: false }).catch(() => undefined);
			rmSync(home, { recursive: true, force: true });
		}
	}, 180_000);

	it('stops every instance', async () => {
		await agent.call('pm2.action', { name: user, action: 'stop' }, { timeoutMs: 60_000 });
		expect(await ask()).toBeNull();
		// pgrep ends with 1 when there is none
		expect(() => execFileSync('pgrep', ['-u', user])).toThrow();
	});
});
