import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'cluster-runner-'));
const running: ChildProcess[] = [];
afterEach(() => {
	for (const c of running.splice(0)) c.kill('SIGKILL');
});

const freePort = () =>
	new Promise<number>((done) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => done(port));
		});
	});

const APP = join(dir, 'app.cjs');
writeFileSync(
	APP,
	`if (require('node:fs').existsSync(process.argv[2])) process.exit(7);
	require('node:http').createServer((q, r) => {
		if (q.url === '/crash') process.exit(3);
		if (q.url === '/slow') return void setTimeout(() => r.end('{"slow":true}'), 1500);
		r.setHeader('connection', 'close');
		r.end(JSON.stringify({ pid: process.pid, slot: process.env.NODE_APP_INSTANCE, flag: process.execArgv,
			leaked: Object.keys(process.env).filter((k) => k.startsWith('ATC_CLUSTER')) }));
	}).listen(process.env.PORT, '127.0.0.1');`
);

type Answer = { pid: number; slot: string; flag: string[]; leaked: string[] };

async function start(broken = join(dir, 'never')) {
	const port = await freePort();
	const child = spawn(process.execPath, [resolve('install/cluster-runner.mjs'), APP, broken], {
		env: {
			...process.env,
			PORT: String(port),
			ATC_CLUSTER_INSTANCES: '2',
			ATC_CLUSTER_NODE_ARGS: '["--no-warnings"]'
		},
		stdio: 'ignore'
	});
	running.push(child);
	const ended = new Promise<number | null>((done) => child.once('exit', done));
	const ask = (path = '/') =>
		// with a limit: a connection Node hands to an instance in the moment it dies is never answered
		fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) }).then(
			(r) => r.json() as Promise<Answer>,
			() => null
		);
	/** The pids that answer, once there are two that are not in `not`. */
	const pair = (not: number[] = []) =>
		expect
			.poll(
				async () => {
					const seen = new Map<number, Answer>();
					for (let i = 0; i < 8; i++) {
						const a = await ask();
						if (a) seen.set(a.pid, a);
					}
					answers = [...seen.values()];
					return seen.size === 2 && answers.every((a) => !not.includes(a.pid));
				},
				{ timeout: 30_000, interval: 100 }
			)
			.toBe(true)
			.then(() => answers);
	let answers: Answer[] = [];
	return { child, ended, ask, pair };
}

describe('cluster-runner.mjs', { timeout: 90_000 }, () => {
	it('shares the port between the instances, with the node options of the app', async () => {
		const app = await start();
		const two = await app.pair();
		expect(two.map((a) => a.slot).sort()).toEqual(['0', '1']);
		expect(two[0].flag).toEqual(['--no-warnings']);
		expect(two[0].leaked).toEqual([]);
		app.child.kill('SIGINT');
		expect(await app.ended).toBe(0);
	});

	it('starts a crashed instance again while the other serves', async () => {
		const app = await start();
		const before = (await app.pair()).map((a) => a.pid);
		await app.ask('/crash');
		await expect
			.poll(async () => (await app.pair()).filter((a) => !before.includes(a.pid)).length, {
				timeout: 30_000
			})
			.toBe(1);
		expect(app.child.exitCode).toBeNull();
	});

	it('replaces the instances on SIGHUP: answers under way finish, others go on', async () => {
		const app = await start();
		const before = (await app.pair()).map((a) => a.pid);
		let refused = 0;
		let over = false;
		const load = (async () => {
			// a connection made in the moment an instance closes may be reset: a proxy asks again
			while (!over) if (!(await app.ask()) && !(await app.ask())) refused++;
		})();
		const slow = [app.ask('/slow'), app.ask('/slow')];
		app.child.kill('SIGHUP');
		expect(await Promise.all(slow)).toEqual([{ slow: true }, { slow: true }]);
		await app.pair(before);
		over = true;
		await load;
		expect(refused).toBe(0);
	});

	it('keeps the old instances when the new ones do not start', async () => {
		const broken = join(dir, 'broken');
		const app = await start(broken);
		const before = (await app.pair()).map((a) => a.pid).sort();
		writeFileSync(broken, '');
		app.child.kill('SIGHUP');
		await new Promise((r) => setTimeout(r, 2000));
		expect((await app.pair()).map((a) => a.pid).sort()).toEqual(before);
		rmSync(broken);
	});

	// pm2 counts these ends: an app that cannot start has to be seen as one
	it('ends with the code of the app when no instance comes up', async () => {
		const broken = join(dir, 'broken-start');
		writeFileSync(broken, '');
		expect(await (await start(broken)).ended).toBe(7);
	});
});
