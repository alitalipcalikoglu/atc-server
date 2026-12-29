// A remote disk and a scheduled task on the real system: systemd, rclone and an SSH server of the
// test's own on a port of this machine. Until 2026-12-23 both ran against stand-ins
// only. Root and systemd; everything carries the test's own name and is removed again, the disks and
// tasks the server has are not touched.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../agent/src/ops/all.js';
import { needs, quietly, runOp } from './lib.js';

const SSHD = '/usr/sbin/sshd';
const ready = process.getuid?.() === 0 && existsSync('/run/systemd/system') && existsSync(SSHD);
needs(ready, 'host-units.real: skipped, it needs root, systemd and sshd');

const run = (cmd: string, ...args: string[]) =>
	execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ask: () => unknown, what: string, ms = 30_000): Promise<void> {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ask()) return;
	throw new Error(what);
}
const freePort = () =>
	new Promise<number>((done) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const { port } = s.address() as { port: number };
			s.close(() => done(port));
		});
	});

// made by the installer; whichever operation came first would make it with its own mode
if (ready && !existsSync('/etc/atc-server')) {
	mkdirSync('/etc/atc-server');
	chmodSync('/etc/atc-server', 0o751);
}

describe.skipIf(!ready)('a remote disk over SFTP', () => {
	const name = `real-test-${process.pid}`;
	const mount = `/mnt/${name}`;
	const base = ready ? mkdtempSync(join(tmpdir(), 'atc-real-sftp-')) : '';
	const far = join(base, 'far');
	let sshd: ChildProcess;
	let port = 0;
	let hostKeys: string[] = [];

	beforeAll(async () => {
		mkdirSync(far);
		mkdirSync('/run/sshd', { recursive: true });
		for (const key of ['host', 'client'])
			run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(base, key));
		port = await freePort();
		writeFileSync(
			join(base, 'sshd_config'),
			[
				`Port ${port}`,
				'ListenAddress 127.0.0.1',
				`HostKey ${base}/host`,
				`AuthorizedKeysFile ${base}/client.pub`,
				`PidFile ${base}/pid`,
				'StrictModes no',
				'PermitRootLogin prohibit-password',
				'PasswordAuthentication no',
				'UsePAM yes',
				'Subsystem sftp internal-sftp',
				''
			].join('\n')
		);
		sshd = spawn(SSHD, ['-D', '-f', join(base, 'sshd_config')], { stdio: 'ignore' });
		await until(() => {
			try {
				return run('ssh-keyscan', '-T', '2', '-p', String(port), '127.0.0.1') !== '';
			} catch {
				return false;
			}
		}, 'the SSH server of the test does not answer');
		// as the panel asks for them, before anything is sent there
		const shown = await runOp('remote.hostKeys', { host: '127.0.0.1', port });
		hostKeys = shown.keys.map((k) => k.key);
	});
	afterAll(async () => {
		await runOp('remotedisk.remove', { name }).catch(() => undefined);
		sshd.kill();
		quietly(() => rmSync(base, { recursive: true, force: true }));
	});
	const disk = () => ({
		kind: 'sftp' as const,
		name,
		host: '127.0.0.1',
		port,
		user: 'root',
		path: far,
		password: '',
		privateKey: readFileSync(join(base, 'client'), 'utf8'),
		readOnly: false,
		uid: 0,
		gid: 0,
		uploadLimit: 0,
		hostKeys
	});

	it('is refused while nobody confirmed who the server is, or when it is another', async () => {
		const pub = readFileSync(join(base, 'client.pub'), 'utf8').split(' ').slice(0, 2).join(' ');
		for (const keys of [undefined, [pub]])
			await expect(
				runOp('remotedisk.apply', { disk: { ...disk(), hostKeys: keys }, create: true })
			).rejects.toThrow();
		expect(existsSync(`/etc/systemd/system/atc-disk-${name}.service`)).toBe(false);
	});

	it('is refused with a key the server does not know, and leaves nothing behind', async () => {
		run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(base, 'stranger'));
		const privateKey = readFileSync(join(base, 'stranger'), 'utf8');
		await expect(
			runOp('remotedisk.apply', { disk: { ...disk(), privateKey }, create: true })
		).rejects.toThrow();
		expect(existsSync(`/etc/systemd/system/atc-disk-${name}.service`)).toBe(false);
		expect(run('findmnt', '-rn', '-o', 'TARGET').split('\n')).not.toContain(mount);
	});

	it('is mounted, and a file goes both ways', async () => {
		writeFileSync(join(far, 'there.txt'), 'from the server');
		expect(await runOp('remotedisk.apply', { disk: disk(), create: true })).toMatchObject({
			ok: true
		});
		expect(run('findmnt', '-rn', '-o', 'TARGET').split('\n')).toContain(mount);
		expect(readFileSync(join(mount, 'there.txt'), 'utf8')).toBe('from the server');
		writeFileSync(join(mount, 'here.txt'), 'from the panel');
		// (rclone sends a written file a few seconds after it was closed)
		await until(
			() =>
				existsSync(join(far, 'here.txt')) &&
				readFileSync(join(far, 'here.txt'), 'utf8') === 'from the panel',
			'the file did not reach the server',
			60_000
		);
		const { disks } = await runOp('remotedisk.status', { names: [name], pending: true });
		expect(disks).toMatchObject([{ name, state: 'connected', error: null }]);
	});

	it('is taken off again, with its unit and its secrets; the files stay on the server', async () => {
		await runOp('remotedisk.remove', { name });
		expect(run('findmnt', '-rn', '-o', 'TARGET').split('\n')).not.toContain(mount);
		expect(existsSync(`/etc/systemd/system/atc-disk-${name}.service`)).toBe(false);
		expect(readFileSync(join(far, 'here.txt'), 'utf8')).toBe('from the panel');
	});
});

describe.skipIf(!ready)('a scheduled task', () => {
	const id = `real-test-${process.pid}`;
	const unit = `atc-task-${id}`;
	/** Every task the server has: named at each sync, or the agent would take them for removed. */
	const others = () =>
		readdirSync('/etc/systemd/system')
			.map((f) => /^atc-task-(.+)\.timer$/.exec(f)?.[1])
			.filter((x): x is string => x !== undefined && x !== id);
	const task = (over: object) => ({
		id,
		user: 'nobody',
		cwd: '/tmp',
		script: 'echo "as $(id -un) in $PWD with $GREETING"',
		env: { GREETING: 'merhaba' },
		calendars: ['*-*-* *:*:0/2'],
		timeoutSec: 60,
		persistent: false,
		enabled: true,
		...over
	});
	const sync = (tasks: ReturnType<typeof task>[]) => runOp('tasks.sync', { tasks, keep: others() });
	afterAll(async () => {
		await sync([]);
	});

	it('is started by its timer, as its user, and its runs are recorded', async () => {
		expect(await sync([task({})])).toEqual({ problems: [] });
		// found by this test (2026-12-25): the folder of the settings let only root and the panel through,
		// and every task of an app ended with "Permission denied" before its first line
		const script = `/etc/atc-server/tasks/${id}.sh`;
		expect(run('stat', '-c', '%a %U:%G', script)).toBe('640 root:' + run('id', '-gn', 'nobody'));
		expect(run('stat', '-c', '%a', '/etc/atc-server', '/etc/atc-server/tasks')).toBe('751\n711');
		const ended = async () =>
			(await runOp('tasks.runs', { ids: [id] })).runs.filter((r) => r.finishedAt !== null);
		await until(async () => (await ended()).length >= 2, 'the timer did not start the task twice');
		const [first] = await ended();
		expect(first).toMatchObject({ id, result: 'success', code: 0 });
		const { output } = await runOp('tasks.output', { inv: first.inv });
		expect(output).toContain('as nobody in /tmp with merhaba');
	});

	it('does not start any more once it is switched off, and says how a run failed', async () => {
		expect(await sync([task({ enabled: false, script: 'exit 3' })])).toEqual({ problems: [] });
		await sleep(1500);
		const count = async () => (await runOp('tasks.runs', { ids: [id] })).runs.length;
		const before = await count();
		await sleep(5000);
		expect(await count()).toBe(before);
		await runOp('tasks.start', { id });
		await until(
			async () => (await runOp('tasks.runs', { ids: [id] })).runs.some((r) => r.code === 3),
			'the failed run was not recorded'
		);
	});

	it('goes with its units when it is removed, and the other tasks stay', async () => {
		const had = others();
		expect(await sync([])).toEqual({ problems: [] });
		expect(existsSync(`/etc/systemd/system/${unit}.timer`)).toBe(false);
		expect(existsSync(`/etc/systemd/system/${unit}.service`)).toBe(false);
		expect(others()).toEqual(had);
	});
});
