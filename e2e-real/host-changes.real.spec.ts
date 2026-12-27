// Swap, disk limits and WireGuard on the real system. These change the server itself (its swap file,
// /etc/fstab, the wg0 interface) and cannot be told apart from what a server already has: only on a
// machine that is thrown away, which CI says with ATC_THROWAWAY=1. Until 2026-12-23 all
// three ran against stand-ins only, where a mistake shows first as a server that does not start.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fstabErrors } from '../agent/src/ops/quota.js';
import '../agent/src/ops/all.js';
import { needs, quietly, runOp } from './lib.js';

const ready =
	process.getuid?.() === 0 &&
	existsSync('/run/systemd/system') &&
	process.env.ATC_THROWAWAY === '1';
needs(ready, 'host-changes.real: skipped, it needs root and a machine that is thrown away');

const MB = 1024 * 1024;
const FSTAB = '/etc/fstab';
const run = (cmd: string, ...args: string[]) =>
	execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The errors of the server's fstab; the runner's own has one from the start. */
const fstabProblems = () => {
	const r = spawnSync('findmnt', ['--verify', '--tab-file', FSTAB], { encoding: 'utf8' });
	return fstabErrors(`${r.stdout}\n${r.stderr}`);
};

describe.skipIf(!ready)('the swap file', () => {
	const swaps = () => run('swapon', '--show=NAME,SIZE', '--bytes', '--noheadings');

	it('is made, replaced by one of another size and taken away, in fstab too', async () => {
		const before = fstabProblems();
		await runOp('system.setSwap', { sizeBytes: 256 * MB });
		expect(swaps()).toMatch(/^\/swapfile2?\s/m);
		const first = /^(\/swapfile2?)\s/m.exec(swaps())![1];
		expect(readFileSync(FSTAB, 'utf8')).toContain(`${first} none swap sw 0 0`);
		expect(fstabProblems().filter((e) => !before.includes(e))).toEqual([]);

		await runOp('system.setSwap', { sizeBytes: 384 * MB });
		const second = /^(\/swapfile2?)\s/m.exec(swaps())![1];
		expect(second).not.toBe(first);
		expect(existsSync(first)).toBe(false);
		expect(readFileSync(FSTAB, 'utf8')).not.toContain(`${first} none`);

		await runOp('system.setSwap', { sizeBytes: 0 });
		expect(swaps()).not.toContain('/swapfile');
		expect(existsSync(second)).toBe(false);
		expect(readFileSync(FSTAB, 'utf8')).not.toContain('/swapfile');
	});
});

describe.skipIf(!ready)('a disk limit', () => {
	const APPS = '/srv/apps';
	const base = ready ? mkdtempSync(join(tmpdir(), 'atc-real-quota-')) : '';
	const image = join(base, 'image');
	const before = ready ? readFileSync(FSTAB, 'utf8') : '';

	// a small disk of the test's own over the folder of the apps, mounted from fstab as a server's is
	beforeAll(() => {
		writeFileSync(image, '');
		truncateSync(image, 256 * MB);
		run('mkfs.ext4', '-q', '-m', '0', image);
		mkdirSync(APPS, { recursive: true });
		writeFileSync(FSTAB, `${before.replace(/\n*$/, '\n')}${image} ${APPS} ext4 loop 0 0\n`);
		run('mount', APPS);
		run('install', '-d', '-o', 'nobody', `${APPS}/files`);
	});
	afterAll(() => {
		quietly(() => run('quotaoff', '-u', APPS));
		quietly(() => run('umount', '-l', APPS));
		writeFileSync(FSTAB, before);
		for (const f of readdirSync('/etc'))
			if (f.startsWith('fstab.atc-')) rmSync(join('/etc', f), { force: true });
		rmSync(base, { recursive: true, force: true });
	});
	const write = (name: string, mb: number) =>
		run(
			'runuser',
			'-u',
			'nobody',
			'--',
			'dd',
			'if=/dev/zero',
			`of=${APPS}/files/${name}`,
			'bs=1M',
			`count=${mb}`
		);

	it('is switched on without a restart and holds: a write past it is refused', async () => {
		expect(await runOp('quota.status', {})).toMatchObject({ mount: APPS, state: 'off' });
		await runOp('quota.enable', {});
		expect(await runOp('quota.status', {})).toMatchObject({ mount: APPS, state: 'on' });
		// a restart of the server keeps it
		expect(readFileSync(FSTAB, 'utf8')).toMatch(
			/ \/srv\/apps ext4 loop,usrjquota=aquota\.user,jqfmt=vfsv1 0 0/
		);
		await runOp('quota.set', { user: 'nobody', limitMb: 20 });
		write('fits', 10);
		expect(() => write('too-much', 30)).toThrow(/quota/i);
		const { users } = await runOp('quota.usage', {});
		expect(users.nobody.limitKb).toBe(20 * 1024);
		expect(users.nobody.usedKb).toBeGreaterThan(10 * 1024 - 1);
		expect(users.nobody.usedKb).toBeLessThanOrEqual(20 * 1024);

		await runOp('quota.set', { user: 'nobody', limitMb: null });
		write('too-much', 30);
	});
});

describe.skipIf(!ready)('the VPN', () => {
	/** A WireGuard key pair, made in memory: the raw 32 bytes at the end of the encoded key. */
	const pair = () => {
		const { publicKey, privateKey } = generateKeyPairSync('x25519');
		const raw = (der: Buffer) => der.subarray(-32).toString('base64');
		return {
			publicKey: raw(publicKey.export({ type: 'spki', format: 'der' })),
			privateKey: raw(privateKey.export({ type: 'pkcs8', format: 'der' }))
		};
	};
	const server = pair();
	const device = (n: number) => ({
		publicKey: pair().publicKey,
		presharedKey: randomBytes(32).toString('base64'),
		address: `10.77.0.${n}`
	});
	const devices = [device(2), device(3)];
	const apply = (peers: typeof devices, enabled = true) =>
		runOp('vpn.apply', {
			enabled,
			privateKey: server.privateKey,
			address: '10.77.0.1',
			subnet: '10.77.0.0/24',
			port: 51899,
			peers,
			dns: { enabled: false, names: [] },
			guards: []
		});
	afterAll(async () => {
		await runOp('vpn.remove', {});
	});

	it('comes up with its devices, takes a new one without going down, and is removed', async () => {
		await runOp('vpn.install', {});
		expect(await apply(devices.slice(0, 1))).toEqual({ ok: true, active: true });
		const shown = () => run('wg', 'show', 'wg0', 'allowed-ips');
		expect(run('wg', 'show', 'wg0', 'public-key')).toBe(server.publicKey);
		expect(run('wg', 'show', 'wg0', 'listen-port')).toBe('51899');
		expect(run('ip', '-br', 'address', 'show', 'wg0')).toContain('10.77.0.1/');
		expect(shown()).toContain(devices[0].publicKey);

		const index = readFileSync('/sys/class/net/wg0/ifindex', 'utf8');
		await apply(devices);
		expect(shown()).toContain(devices[1].publicKey);
		// the same interface: the devices that were connected stayed so
		expect(readFileSync('/sys/class/net/wg0/ifindex', 'utf8')).toBe(index);

		await apply([], false);
		expect(existsSync('/sys/class/net/wg0')).toBe(false);
		await runOp('vpn.remove', {});
		expect(existsSync('/etc/wireguard/wg0.conf')).toBe(false);
	});
});

// regression: deleting an account killed every process of its number, those of containers too: the
// first account of a server is 1000, the number most images run their programs with
describe.skipIf(!ready)('an account that is deleted', () => {
	const NAME = 'atcrealgone';
	const BOX = 'atc-real-same-number';
	afterAll(() => {
		quietly(() => run('docker', 'rm', '-f', BOX));
		quietly(() => run('userdel', '-r', NAME));
	});

	it('takes its own processes along, and none of a container with the same number', async () => {
		const { uid } = (await runOp('users.create', {
			name: NAME,
			home: `/home/${NAME}`,
			shell: '/bin/bash',
			system: false
		})) as { uid: number };
		run('docker', 'run', '-d', '--name', BOX, '-u', String(uid), 'alpine:3.22', 'sleep', '300');
		const own = spawn('runuser', ['-u', NAME, '--', 'sleep', '300'], { stdio: 'ignore' });
		const ended = new Promise((done) => own.on('exit', done));
		const running = () => spawnSync('pgrep', ['-u', String(uid), '-c'], { encoding: 'utf8' });
		await expect.poll(() => Number(running().stdout)).toBe(2);

		await runOp('users.delete', { name: NAME, removeHome: true });
		await ended;
		expect(run('docker', 'inspect', '-f', '{{.State.Running}} {{.RestartCount}}', BOX)).toBe(
			'true 0'
		);
		expect(Number(running().stdout)).toBe(1);
		expect(readFileSync('/etc/passwd', 'utf8')).not.toContain(NAME);
	});
});

// The guards that keep an administrator able to sign in count on what is read here; the tools that
// change it and the server's own sshd write and read the same files
describe.skipIf(!ready)('an administrator whose account has ended', () => {
	const NAME = 'atcrealadmin';
	const shadow = () => run('getent', 'shadow', NAME).trim().split(':');
	afterAll(() => {
		quietly(() => run('userdel', '-r', NAME));
	});

	it('is not counted as one who can sign in', async () => {
		await runOp('users.create', {
			name: NAME,
			home: `/home/${NAME}`,
			shell: '/bin/bash',
			system: false
		});
		const [, group = ''] = /^(sudo|wheel):/m.exec(readFileSync('/etc/group', 'utf8')) ?? [];
		run('usermod', '-aG', group, NAME);
		const dir = mkdtempSync(join(tmpdir(), 'atc-key-'));
		run('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'k'));
		const key = readFileSync(join(dir, 'k.pub'), 'utf8');
		rmSync(dir, { recursive: true });
		await runOp('ssh.keys.add', { user: NAME, key });
		const seen = async () => {
			const { admins } = await runOp('ssh.config', {});
			return admins.find((a) => a.name === NAME);
		};
		expect(await seen()).toEqual({ name: NAME, key: true, password: false });
		run('chage', '-E', '1', NAME);
		expect(await seen()).toEqual({ name: NAME, key: false, password: false });
		run('chage', '-E', '-1', NAME);
		run('chmod', 'g+w', `/home/${NAME}`);
		expect(await seen()).toEqual({ name: NAME, key: false, password: false });
		run('chmod', 'g-w', `/home/${NAME}`);
		expect((await seen())?.key).toBe(true);
	});

	it('gets its way in back as it was when it could not be deleted', async () => {
		// no administrator any more: here it may be the only one who could sign in, and stays then
		run('usermod', '-G', '', '-p', '$6$abc$def', '--expiredate', '2099-01-02', NAME);
		const before = shadow();
		// `userdel` needs the file of the groups and finds it held; the steps before it do not
		writeFileSync('/etc/group.lock', String(process.pid));
		try {
			await expect(runOp('users.delete', { name: NAME, removeHome: true })).rejects.toMatchObject({
				detail: { accountKept: { name: NAME, shut: null } }
			});
		} finally {
			rmSync('/etc/group.lock', { force: true });
		}
		expect(shadow()).toEqual(before);
		run('usermod', '-p', '*', '--expiredate', '', NAME);
		expect(await runOp('users.delete', { name: NAME, removeHome: true })).toEqual({ ok: true });
	});
});

// `/home` on another disk is reached by a link on many servers; the folder of a deleted account is
// judged and removed where it really is, and only that one
describe.skipIf(!ready)('the folder of an account below a link', () => {
	const NAME = 'atcreallink';
	const disk = mkdtempSync(join(tmpdir(), 'atc-homes-'));
	const homes = join(tmpdir(), `atc-link-${process.pid}`);
	afterAll(() => {
		quietly(() => run('userdel', NAME));
		rmSync(homes, { force: true });
		rmSync(disk, { recursive: true, force: true });
	});

	it('goes with the account, and its neighbour stays', async () => {
		run('chmod', '755', disk);
		symlinkSync(disk, homes);
		mkdirSync(join(disk, 'other'));
		await runOp('users.create', {
			name: NAME,
			home: join(homes, NAME),
			shell: '/bin/bash',
			system: false
		});
		mkdirSync(join(disk, NAME, 'deep/er'), { recursive: true });
		expect(await runOp('users.delete', { name: NAME, removeHome: true })).toEqual({ ok: true });
		expect(readdirSync(disk)).toEqual(['other']);
	});
});
