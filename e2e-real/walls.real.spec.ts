// Where the hosted apps may connect to, on the real nftables and the real Docker: an "internet" of
// two addresses in a network namespace of its own, an app's account and containers that try both.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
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
type Target = Parameters<typeof runOp<'walls.apply'>>[1]['targets'][number];
const apply = (targets: (Omit<Target, 'near'> & { near?: Target['near'] })[]) =>
	runOp('walls.apply', { targets: targets.map((t) => ({ near: null, ...t })) });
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
				proto: 'tcp',
				near: false,
				container: null
			});
			// regression: one that came in front of it in the list got what it had been refused
			const other = { kind: 'app' as const, target: 'app-atc-real-first', allow: [] };
			await apply([other, { kind: 'app', target: user, allow: [] }]);
			expect((await status()).refused.map((r) => r.target)).not.toContain(other.target);
		} finally {
			local.kill();
		}
	}, 60_000);

	// regression: the list put back after a failed write was taken for the one in force
	it('goes back to the list of before when the new one cannot be written', async () => {
		const strict = [{ kind: 'app' as const, target: user, allow: [] }];
		const rules = '/var/lib/atc-walls/rules.nft';
		await apply(strict);
		rmSync(rules);
		mkdirSync(rules);
		try {
			const loose = [{ kind: 'app' as const, target: user, allow: [{ host: ONE, port: null }] }];
			await expect(apply(loose)).rejects.toThrow();
			await apply(strict).catch(() => undefined);
			expect(asApp(ONE)).toBe('no');
			expect((await status()).state).toBe('failed');
		} finally {
			rmSync(rules, { recursive: true });
		}
		await apply(strict);
		expect((await status()).state).toBe('on');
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

	const NOTHING = { ports: [], containers: [], stacks: [] };
	const serve = 'echo hello > /tmp/index.html; exec httpd -f -p 8080 -h /tmp';
	/** A container with a page on port 8080. */
	const serving = (name: string, ...more: string[]) =>
		docker('run', '-d', '--name', name, ...more, IMAGE, 'sh', '-c', serve);

	it('an app reaches its own port and what it was given, not what others have', async () => {
		const page = `require('http').createServer((q, r) => r.end('hello')).listen(process.argv[1], '127.0.0.1')`;
		const listen = (port: number, as: string[] = []) => {
			const [cmd = '', ...args] = [...as, process.execPath, '-e', page, String(port)];
			return spawn(cmd, args, { stdio: 'ignore' });
		};
		serving('atc-real-db', '-p', '127.0.0.1:39583:8080');
		const own = listen(39581, ['setpriv', `--reuid=${uid}`, `--regid=${uid}`, '--clear-groups']);
		const other = listen(39582);
		try {
			await vi.waitFor(() => {
				for (const p of [39581, 39582, 39583])
					if (asApp('127.0.0.1', p) !== 'ok') throw new Error(`${p}`);
			}, 20_000);
			const address = docker(
				'inspect',
				'-f',
				'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
				'atc-real-db'
			).trim();
			const all = () => [
				asApp('127.0.0.1', 39581),
				asApp('127.0.0.1', 39582),
				asApp('127.0.0.1', 39583),
				asApp(address)
			];
			await apply([{ kind: 'app', target: user, allow: null, near: NOTHING }]);
			expect(all()).toEqual(['ok', 'no', 'no', 'no']);
			// the world outside is not part of it
			expect(asApp(ONE)).toBe('ok');
			// a step of a deploy is the app's own code: it is held as well
			const [cmd = '', ...args] = curl('127.0.0.1', 39583);
			const worker = asWorker(cmd, args, { uid, gid: uid });
			expect(attempt(worker.cmd, [...worker.args])).toBe('no');
			expect((await status()).refused).toContainEqual({
				kind: 'app',
				target: user,
				address,
				port: 8080,
				proto: 'tcp',
				near: true,
				container: 'atc-real-db'
			});
			const given = { ...NOTHING, containers: ['atc-real-db'] };
			await apply([{ kind: 'app', target: user, allow: null, near: given }]);
			expect(all()).toEqual(['ok', 'no', 'ok', 'ok']);
			await apply([{ kind: 'app', target: user, allow: [], near: { ...NOTHING, ports: [39582] } }]);
			expect(all()).toEqual(['ok', 'ok', 'no', 'no']);
			expect(asApp(ONE)).toBe('no');
		} finally {
			own.kill();
			other.kill();
			quietly(() => docker('rm', '-f', 'atc-real-db'));
		}
	}, 120_000);

	it('a stack reaches on the shared network only what it was given', async () => {
		let made = false;
		quietly(() => (made = docker('network', 'create', 'atc') !== ''));
		const names = ['atc-real-near', 'atc-real-db', 'atc-real-else'];
		const hold = (containers: string[]) =>
			apply([
				{ kind: 'stack', target: 'atc-real-near', allow: null, near: { ...NOTHING, containers } }
			]);
		const label = ['--label', 'com.docker.compose.project=atc-real-near'];
		try {
			start('atc-real-near', '--network', 'atc', '--cap-add', 'NET_ADMIN', ...label);
			serving('atc-real-db', '--network', 'atc');
			serving('atc-real-else', '--network', 'atc', '--label', 'atc.database=else');
			await vi.waitFor(() => {
				for (const n of names.slice(1)) if (inside('atc-real-near', n) !== 'ok') throw new Error(n);
			}, 20_000);
			// a conversation from before the limit, which goes on under it: a question after five seconds
			const late = (host: string) =>
				docker(
					...['exec', '-d', 'atc-real-near', 'sh', '-c'],
					`(sleep 5; printf 'GET / HTTP/1.0\\r\\n\\r\\n'; sleep 3) | nc ${host} 8080 > /tmp/${host}`
				);
			late('atc-real-db');
			late('atc-real-else');
			await hold(['atc-real-db']);
			const heard = (host: string) =>
				docker('exec', 'atc-real-near', 'cat', `/tmp/${host}`).includes('hello');
			await vi.waitFor(() => expect(heard('atc-real-db')).toBe(true), 20_000);
			// regression: a database it was not given went on answering what had begun before
			expect(heard('atc-real-else')).toBe(false);
			expect(inside('atc-real-near', 'atc-real-db')).toBe('ok');
			expect(inside('atc-real-near', 'atc-real-else')).toBe('no');
			expect(inside('atc-real-near', ONE)).toBe('ok');
			// UDP: it answers who asks, and reaches nobody by choosing its own port
			docker(
				...['exec', '-d', 'atc-real-near', 'sh', '-c'],
				'while :; do echo hello | nc -u -l -p 5353 -w 1; done'
			);
			docker(...['exec', '-d', 'atc-real-else', 'sh', '-c'], 'nc -u -l -p 40000 > /tmp/knocked');
			const ask = () =>
				docker('exec', 'atc-real-else', 'sh', '-c', 'echo hi | nc -u -w 2 atc-real-near 5353');
			await vi.waitFor(() => expect(ask()).toContain('hello'), 15_000);
			docker(
				...['exec', 'atc-real-near', 'sh', '-c'],
				'echo knock | nc -u -p 53 -w 1 atc-real-else 40000; true'
			);
			expect(docker('exec', 'atc-real-else', 'cat', '/tmp/knocked')).toBe('');
			// whoever is not held goes on as before, and reaches it
			expect(inside('atc-real-db', 'atc-real-else')).toBe('ok');
			expect((await status()).refused.map((r) => [r.near, r.container])).toContainEqual([
				true,
				'atc-real-else'
			]);
			// with the address of a neighbour it is nobody
			docker('rm', '-f', 'atc-real-db');
			const at = docker(
				'exec',
				'atc-real-near',
				'sh',
				'-c',
				`ip -4 -o addr show eth0 | awk '{print $4}'`
			).trim();
			const taken = at.replace(/\d+\/(\d+)$/, '250/$1');
			docker(
				'exec',
				'atc-real-near',
				'sh',
				'-c',
				`ip addr del ${at} dev eth0; ip addr add ${taken} dev eth0`
			);
			expect(inside('atc-real-near', 'atc-real-else')).toBe('no');
		} finally {
			for (const n of names) quietly(() => docker('rm', '-f', n));
			if (made) quietly(() => docker('network', 'rm', 'atc'));
		}
	}, 120_000);

	it('leaves nothing behind when nobody is held', async () => {
		await apply([]);
		expect((await status()).state).toBe('off');
		expect(asApp(ONE)).toBe('ok');
		expect(run('nft', 'list', 'tables')).not.toContain('atc_walls');
		expect(existsSync('/var/lib/atc-walls')).toBe(false);
		expect(existsSync('/etc/systemd/system/atc-walls.service')).toBe(false);
	}, 60_000);
});
