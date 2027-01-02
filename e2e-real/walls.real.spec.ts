// Where the hosted apps may connect to, on the real nftables and the real Docker: an "internet" of
// two addresses in a network namespace of its own, an app's account and containers that try both.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import '../agent/src/ops/all.js';
import { prepareWorkers } from '../agent/src/worker-process.js';
import { asWorker } from '../agent/src/worker.js';
import { docker, needs, quietly, runOp } from './lib.js';

const ready =
	process.getuid?.() === 0 &&
	existsSync('/run/systemd/system') &&
	existsSync('/var/run/docker.sock');
needs(ready, 'walls.real: skipped, it needs root, systemd and Docker');

const IMAGE = 'busybox:stable';
const user = 'app-atc-real-walls';
const ns = 'atc-real-out';
const [HERE, ONE, TWO] = ['198.51.100.1', '198.51.100.2', '198.51.100.3'];
const [SIX_HERE, SIX_ONE] = ['2001:db8:5::1', '2001:db8:5::2'];
const project = 'atc-real-walls';
const run = (cmd: string, ...args: string[]) =>
	execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let server: ChildProcess | null = null;
let uid = 0;

/** What a connection comes to: `ok`, or `no` (refused or no answer in time). */
const attempt = (cmd: string, args: string[]): 'ok' | 'no' => {
	try {
		return run(cmd, ...args).includes('hello') ? 'ok' : 'no';
	} catch {
		return 'no';
	}
};
const attemptBeside = (cmd: string, args: string[]): Promise<'ok' | 'no'> =>
	new Promise((done) =>
		execFile(cmd, args, (_err, out) => done(out.includes('hello') ? 'ok' : 'no'))
	);
const curl = (host: string, port = 8080) => [
	'curl',
	'-sS',
	'-g',
	'-m',
	'4',
	`http://${host.includes(':') ? `[${host}]` : host}:${port}/`
];
const asApp = (host: string, port?: number) =>
	attempt('runuser', ['-u', user, '--', ...curl(host, port)]);
const inside = (container: string, host: string, port = 8080) =>
	attempt('docker', [
		'exec',
		container,
		'wget',
		'-q',
		'-T',
		'4',
		'-O',
		'-',
		`http://${host}:${port}/`
	]);
const start = (name: string, ...more: string[]) =>
	docker('run', '-d', '--name', name, ...more, IMAGE, 'sleep', '600');
type Targets = Parameters<typeof runOp<'walls.apply'>>[1]['targets'];
const apply = (targets: Targets) => runOp('walls.apply', { targets });
const status = () => runOp('walls.status', {});

describe.skipIf(!ready)('apps under rules', () => {
	beforeAll(async () => {
		await prepareWorkers();
		quietly(() => run('useradd', '--system', '--shell', '/usr/sbin/nologin', user));
		uid = Number(run('id', '-u', user));
		run('ip', 'netns', 'add', ns);
		run('ip', 'link', 'add', 'atcreal0', 'type', 'veth', 'peer', 'name', 'atcreal1', 'netns', ns);
		for (const a of [`${HERE}/24`, `${SIX_HERE}/64`])
			run('ip', 'addr', 'add', a, 'dev', 'atcreal0', ...(a.includes(':') ? ['nodad'] : []));
		run('ip', 'link', 'set', 'atcreal0', 'up');
		const there = (...a: string[]) => run('ip', '-n', ns, ...a);
		there('link', 'set', 'lo', 'up');
		for (const a of [`${ONE}/24`, `${TWO}/24`, `${SIX_ONE}/64`])
			there('addr', 'add', a, 'dev', 'atcreal1', ...(a.includes(':') ? ['nodad'] : []));
		there('link', 'set', 'atcreal1', 'up');
		there('route', 'add', 'default', 'via', HERE);
		server = spawn(
			'ip',
			[
				'netns',
				'exec',
				ns,
				process.execPath,
				'-e',
				`for (const p of [8080, 9090]) require('http').createServer((q, r) => r.end('hello')).listen(p, '::')`
			],
			{ stdio: 'ignore' }
		);
		quietly(() => docker('pull', IMAGE));
		docker('network', 'create', project);
		start(
			'atc-real-held',
			'--network',
			project,
			'--label',
			`com.docker.compose.project=${project}`
		);
		start('atc-real-free', '--network', project);
		start('atc-real-alone', '--label', 'com.docker.compose.project=atc-real-alone');
		await vi.waitFor(() => expect(asApp(ONE)).toBe('ok'), { timeout: 10_000, interval: 200 });
	}, 120_000);

	afterAll(async () => {
		await apply([]);
		server?.kill();
		for (const c of ['held', 'free', 'alone', 'late', 'other'])
			quietly(() => docker('rm', '-f', `atc-real-${c}`));
		quietly(() => docker('network', 'rm', project));
		quietly(() => run('ip', 'link', 'del', 'atcreal0'));
		quietly(() => run('ip', 'netns', 'del', ns));
		quietly(() => run('userdel', user));
	}, 60_000);

	it('an app on the server reaches what is written, on IPv4 and IPv6, and the server itself', async () => {
		const local = spawn(
			process.execPath,
			['-e', `require('http').createServer((q, r) => r.end('hello')).listen(39421, '127.0.0.1')`],
			{ stdio: 'ignore' }
		);
		try {
			await expect.poll(() => asApp('127.0.0.1', 39421)).toBe('ok');
			expect(asApp(SIX_ONE)).toBe('ok');
			await apply([{ kind: 'app', target: user, allow: [] }]);
			expect([asApp(ONE), asApp(SIX_ONE), asApp('127.0.0.1', 39421)]).toEqual(['no', 'no', 'ok']);
			// nobody else is held
			expect(attempt('curl', curl(ONE).slice(1))).toBe('ok');
			await apply([
				{
					kind: 'app',
					target: user,
					allow: [
						{ host: ONE, port: 8080 },
						{ host: '2001:db8:5::/48', port: null }
					]
				}
			]);
			expect([asApp(ONE), asApp(ONE, 9090), asApp(TWO), asApp(SIX_ONE, 9090)]).toEqual([
				'ok',
				'no',
				'no',
				'ok'
			]);
			const s = await status();
			expect(s.state).toBe('on');
			expect(s.refused).toContainEqual({
				kind: 'app',
				target: user,
				address: TWO,
				port: 8080,
				proto: 'tcp'
			});
		} finally {
			local.kill();
		}
	}, 60_000);

	it('a name leads to its address; one without any is told', async () => {
		// /etc/hosts knows the name of this machine
		await apply([
			{ kind: 'app', target: user, allow: [{ host: 'nobody.atc-real.invalid', port: null }] }
		]);
		expect((await status()).unknown).toEqual(['nobody.atc-real.invalid']);
		expect(asApp(ONE)).toBe('no');
	}, 60_000);

	it('the steps of a deploy are free, in the same account', async () => {
		await apply([{ kind: 'app', target: user, allow: [] }]);
		const [cmd = '', ...args] = curl(ONE);
		const worker = asWorker(cmd, args, { uid, gid: uid });
		expect(attempt(worker.cmd, [...worker.args])).toBe('ok');
		expect(asApp(ONE)).toBe('no');
	}, 60_000);

	it('a stack is held, its neighbour on the same network is not', async () => {
		await apply([
			{ kind: 'stack', target: project, allow: [{ host: TWO, port: null }] },
			{ kind: 'stack', target: 'atc-real-alone', allow: [] }
		]);
		expect([
			inside('atc-real-held', ONE),
			inside('atc-real-held', TWO),
			inside('atc-real-free', ONE),
			inside('atc-real-alone', ONE)
		]).toEqual(['no', 'ok', 'ok', 'no']);
		// one that starts later is held from its first packet on, and a free one gets through
		// (beside this process, which is the agent here: it has to see the start)
		const first = (name: string, ...more: string[]) =>
			attemptBeside('docker', [
				'run',
				'--rm',
				'--name',
				name,
				'--network',
				project,
				...more,
				IMAGE,
				'wget',
				'-q',
				'-T',
				'8',
				'-O',
				'-',
				`http://${ONE}:8080/`
			]);
		expect(await first('atc-real-late', '--label', `com.docker.compose.project=${project}`)).toBe(
			'no'
		);
		expect(await first('atc-real-other')).toBe('ok');
	}, 120_000);

	it('a container on the network of the server is told, not taken for held', async () => {
		docker('rm', '-f', 'atc-real-alone');
		start(
			'atc-real-alone',
			'--network',
			'host',
			'--label',
			'com.docker.compose.project=atc-real-alone'
		);
		await apply([{ kind: 'stack', target: 'atc-real-alone', allow: [] }]);
		expect((await status()).problems).toEqual([
			{ kind: 'stack', target: 'atc-real-alone', container: 'atc-real-alone', reason: 'host' }
		]);
	}, 60_000);

	it('leaves nothing behind when nobody is held', async () => {
		await apply([]);
		expect((await status()).state).toBe('off');
		expect(asApp(ONE)).toBe('ok');
		expect(run('nft', 'list', 'tables')).not.toContain('atc_walls');
		expect(existsSync('/var/lib/atc-walls')).toBe(false);
		expect(existsSync('/etc/systemd/system/atc-walls.service')).toBe(false);
	}, 60_000);
});
