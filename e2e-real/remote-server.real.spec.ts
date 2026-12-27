// Another server over real SSH (agent: remote.*): a container with sshd. The installer is replaced
// by a script that writes its arguments; the whole installation runs in the system test. Root and
// Docker; the container is removed again.
import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { needs } from './lib.js';

const ready = process.getuid?.() === 0 && existsSync('/var/run/docker.sock');
needs(ready, 'remote-server.real: skipped, it needs root and Docker');

const name = `atc-real-ssh-${process.pid}`;
const PASSWORD = `p' "$HOME" ş ${process.pid}`;
const docker = (...args: string[]): string =>
	execFileSync('docker', args, { encoding: 'utf8' }).trim();
const inside = (script: string): string => docker('exec', name, 'bash', '-c', script);

describe.skipIf(!ready)('another server over SSH', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-ssh-'));
	let host = '';
	let hostKey = '';
	let privateKey = '';
	const said: string[] = [];
	const run = async (op: string, params: object): Promise<Record<string, unknown>> => {
		const { getOp } = await import('../agent/src/ops/registry.js');
		const { handler, params: schema } = getOp(op as 'remote.check')!;
		const emit = (_event: string, data: unknown) => said.push((data as { line: string }).line);
		return handler(schema.parse(params) as never, {
			id: 't',
			emit,
			signal: new AbortController().signal
		});
	};
	const login = (over: object = {}) => ({
		...{ host, port: 22, user: 'root', hostKey },
		login: { kind: 'password', password: PASSWORD },
		...over
	});

	beforeAll(async () => {
		writeFileSync(
			join(dir, 'install.sh'),
			'main() { echo "args: $*"; echo "uid: $(id -u)"; echo "HATA: örnek" >&2; printf "%064d\\n" 0; }\nmain "$@"\n'
		);
		process.env.ATC_INSTALLER = join(dir, 'install.sh');
		process.env.ATC_SSH_ASKPASS = resolve('install/ssh-askpass');
		await import('../agent/src/ops/all.js');
		docker('run', '-d', '--rm', '--name', name, 'ubuntu:24.04', 'sleep', '1200');
		inside(
			'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-server sudo >/dev/null && mkdir -p /run/sshd'
		);
		inside(
			`echo 'PermitRootLogin yes' > /etc/ssh/sshd_config.d/a.conf; useradd -m -s /bin/bash free; useradd -m -s /bin/bash asks; usermod -aG sudo asks; echo 'free ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/free; echo 'echo hello from the shell' >> /root/.bashrc`
		);
		execFileSync('docker', ['exec', '-i', name, 'chpasswd'], {
			input: ['root', 'free', 'asks'].map((u) => `${u}:${PASSWORD}\n`).join('')
		});
		execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', 'geçiş', '-f', join(dir, 'id')]);
		privateKey = readFileSync(join(dir, 'id'), 'utf8');
		execFileSync(
			'docker',
			[
				'exec',
				'-i',
				name,
				'bash',
				'-c',
				'mkdir -p ~free/.ssh; cat > ~free/.ssh/authorized_keys; chown -R free ~free/.ssh; chmod 700 ~free/.ssh'
			],
			{
				input: readFileSync(join(dir, 'id.pub'))
			}
		);
		docker('exec', '-d', name, '/usr/sbin/sshd', '-D');
		host = docker(
			'inspect',
			'-f',
			'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
			name
		);
		await vi.waitFor(() => run('remote.hostKeys', { host, port: 22 }), {
			timeout: 20_000,
			interval: 500
		});
		const { keys } = await run('remote.hostKeys', { host, port: 22 });
		const [first] = keys as { key: string; fingerprint: string }[];
		hostKey = first.key;
		expect(inside('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')).toContain(first.fingerprint);
	}, 240_000);
	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
		try {
			docker('rm', '-f', name);
		} catch {
			/* gone */
		}
	});

	it('signs in with a password and with a protected key, and sees who may use sudo', async () => {
		expect(await run('remote.check', login())).toEqual({
			os: expect.stringContaining('Ubuntu 24.04') as string,
			root: 'self',
			installed: null
		});
		const key = { kind: 'key', privateKey: privateKey.replace(/\n/g, '\r\n'), passphrase: 'geçiş' };
		expect(await run('remote.check', login({ user: 'free', login: key }))).toMatchObject({
			root: 'sudo'
		});
		expect(await run('remote.check', login({ user: 'asks' }))).toMatchObject({ root: 'none' });
	});

	it('refuses a wrong password, a wrong passphrase and a server with another key', async () => {
		const wrong = { kind: 'password', password: 'no' };
		await expect(run('remote.check', login({ login: wrong }))).rejects.toMatchObject({
			code: 'forbidden'
		});
		const key = { kind: 'key', privateKey, passphrase: 'no' };
		await expect(run('remote.check', login({ user: 'free', login: key }))).rejects.toMatchObject({
			code: 'forbidden'
		});
		const other = readFileSync(join(dir, 'id.pub'), 'utf8').split(' ').slice(0, 2).join(' ');
		await expect(run('remote.check', login({ hostKey: other }))).rejects.toMatchObject({
			code: 'conflict'
		});
		await expect(run('remote.check', login({ port: 2 }))).rejects.toMatchObject({
			code: 'unavailable'
		});
	});

	it('runs the installer as root, streams it and leaves no secret in any place', async () => {
		said.length = 0;
		const params = { release: 'v1.77.0', repo: 'a/b', domain: 'panel.example.com' };
		await run('remote.install', { ...login({ user: 'free' }), ...params });
		expect(said).toContain(
			'args: --release v1.77.0 --repo a/b --yes --domain panel.example.com --ssl'
		);
		expect(said).toEqual(expect.arrayContaining(['uid: 0', 'HATA: örnek', '…']));
		expect(readdirSync('/run/atc-server').filter((n) => n.startsWith('ssh-'))).toEqual([]);
	});

	it('takes the key the panel there hands out, among other lines', async () => {
		writeFileSync(
			join(dir, 'atc'),
			'#!/bin/bash\necho noise\n[ "$*" = "pair --json main" ] && [ "$(id -u)" = 0 ] && echo \'atc:{"token":"atc_x","url":null,"setupToken":"s"}\'\n'
		);
		chmodSync(join(dir, 'atc'), 0o755);
		docker('cp', join(dir, 'atc'), `${name}:/usr/local/sbin/atc`);
		expect(await run('remote.pair', { ...login({ user: 'free' }), name: 'main' })).toEqual({
			token: 'atc_x',
			url: null,
			setupToken: 's'
		});
		writeFileSync(
			join(dir, 'atc'),
			'#!/bin/bash\n[ "$*" = "pair --remove main" ] && [ "$(id -u)" = 0 ] && touch /tmp/unpaired\n'
		);
		docker('cp', join(dir, 'atc'), `${name}:/usr/local/sbin/atc`);
		await run('remote.unpair', { ...login({ user: 'free' }), name: 'main' });
		docker('exec', name, 'test', '-e', '/tmp/unpaired');
		await expect(
			run('remote.unpair', { ...login({ user: 'free' }), name: 'other' })
		).rejects.toMatchObject({ code: 'exec_failed' });
	});
});
