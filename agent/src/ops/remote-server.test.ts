import { describe, expect, it } from 'vitest';
import { ops, remoteLogin } from '../../../src/lib/shared/agent/ops.ts';
import { knownHost, scannedKeys, sshArgs, sshFailure, withoutKeys } from './remote-server.ts';

const ed = `ssh-ed25519 ${'A'.repeat(68)}`;
const rsa = `ssh-rsa ${'B'.repeat(372)}`;
const o = remoteLogin.parse({
	host: 'web2.example.com',
	port: 2222,
	user: 'deploy',
	hostKey: ed,
	login: { kind: 'password', password: "se'cr$et" }
});

describe('another server over SSH', () => {
	it('puts the key to rely on first and leaves out what is no key', () => {
		const text = `# web2:22 SSH-2.0\nweb2 ${rsa}\nweb2 ${ed}\nweb2 ssh-dss AAAA\n\n`;
		expect(scannedKeys(text)).toEqual([ed, rsa]);
	});

	it('takes only the confirmed key and has no secret among its arguments', () => {
		expect(knownHost(o)).toBe(`[web2.example.com]:2222 ${ed}\n`);
		expect(knownHost({ ...o, port: 22 })).toBe(`web2.example.com ${ed}\n`);
		const args = sshArgs(o, '/run/x', 'sh -s');
		expect(args).toContain('StrictHostKeyChecking=yes');
		expect(args).toContain('HostKeyAlgorithms=ssh-ed25519');
		expect(args.join(' ')).not.toContain("se'cr");
		expect(args.slice(-3)).toEqual(['--', 'web2.example.com', 'sh -s']);
		const key = {
			...o,
			login: { kind: 'key' as const, privateKey: 'PRIVATE', passphrase: 'pass' }
		};
		const withKey = sshArgs(key, '/run/x', 'sh -s').join(' ');
		expect(withKey).toContain('IdentityFile=/run/x/key');
		expect(withKey).not.toContain('PRIVATE');
	});

	it('tells a refused sign-in from another host key and from no connection', () => {
		const code = (...lines: string[]) => sshFailure(lines).code;
		expect(code('deploy@web2: Permission denied (publickey,password).')).toBe('forbidden');
		expect(code('Load key "/run/x/key": error in libcrypto', 'x: Permission denied')).toBe(
			'forbidden'
		);
		expect(code('No ED25519 host key is known', 'Host key verification failed.')).toBe('conflict');
		expect(code('ssh: connect to host web2 port 22: Connection refused')).toBe('unavailable');
	});

	it('refuses what could become another argument or another command there', () => {
		const install = ops['remote.install'].params;
		const good = { ...o, release: 'v1.77.0', repo: 'a/b', domain: 'panel.example.com' };
		expect(install.safeParse(good).success).toBe(true);
		for (const bad of [
			{ host: '-oProxyCommand=id' },
			{ user: '-x' },
			{ domain: "a'; id; '" },
			{ repo: 'a/b;id' },
			{ release: 'latest' },
			{ hostKey: `${ed}\nother ${ed}` }
		])
			expect(install.safeParse({ ...good, ...bad }).success, JSON.stringify(bad)).toBe(false);
	});

	it('keeps the key of the first account out of the stored log', () => {
		expect(withoutKeys(`Kurulum anahtarı:  ${'0f'.repeat(32)}`)).toBe('Kurulum anahtarı:  …');
	});
});
