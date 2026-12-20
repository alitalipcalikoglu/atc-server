import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	addFirewallRule,
	addKey,
	fakeSecurity,
	firewallStatus,
	listShellUsers,
	portCovers,
	resetFakeSecurity,
	securityFindings,
	setFirewall,
	setSshConfig,
	sshAllowed,
	sshConfig,
	fail2banStatus,
	installFail2ban,
	banIp
} from './security.js';
import { resetJobs } from './jobs.js';
import { generateEd25519 } from './ssh-keygen.js';

describe('security adapter', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetFakeSecurity();
		resetJobs();
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('matches ports against ufw rule specs', () => {
		expect(portCovers('22/tcp', 22)).toBe(true);
		expect(portCovers('80,443/tcp', 443)).toBe(true);
		expect(portCovers('6000:6100/tcp', 6050)).toBe(true);
		expect(portCovers('6000:6100/tcp', 6101)).toBe(false);
		expect(portCovers('Anywhere', 2222)).toBe(true);
		expect(
			sshAllowed(
				[
					{
						num: 1,
						to: '80/tcp',
						action: 'ALLOW',
						direction: 'IN',
						from: 'Anywhere',
						v6: false,
						comment: null
					}
				],
				[22, 2222]
			)
		).toBe(false);
	});

	it('runs the firewall flow against the fake', async () => {
		expect((await firewallStatus()).active).toBe(false);
		await addFirewallRule({
			action: 'allow',
			port: '8080',
			proto: 'tcp',
			from: '10.0.0.0/8',
			comment: 'metrics'
		});
		await setFirewall(true);
		const st = await firewallStatus();
		expect(st.active).toBe(true);
		expect(st.rules.find((r) => r.to === '8080/tcp')).toMatchObject({
			from: '10.0.0.0/8',
			comment: 'metrics'
		});
		// enabling allows SSH and the panel's web ports by itself
		expect(sshAllowed(st.rules, st.sshPorts)).toBe(true);
		expect(st.rules.some((r) => r.to === '80,443/tcp' && r.action === 'ALLOW')).toBe(true);
	});

	it('refuses to turn password login off without a keyed sudo user', async () => {
		fakeSecurity().keys = {};
		await expect(setSshConfig({ passwordAuthentication: false })).rejects.toThrow(/authorized key/);
		await addKey(
			'atc',
			'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTests000000000000000000000000 atc@mac'
		);
		const c = await setSshConfig({ passwordAuthentication: false, port: 2222 });
		expect(c).toMatchObject({
			passwordAuthentication: false,
			port: 2222,
			sudoUsersWithKeys: ['atc']
		});
		expect((await sshConfig()).port).toBe(2222);
	});

	// regression: the fake took the first 20 characters as the fingerprint, the same for every
	// ed25519 key, so a second key broke the key list (each_key_duplicate)
	it('fingerprints keys like ssh-keygen and refuses the same key twice', async () => {
		const one = generateEd25519('a@x');
		const two = generateEd25519('b@x');
		expect((await addKey('deploy', one.publicKey)).fingerprint).toBe(one.fingerprint);
		expect((await addKey('deploy', two.publicKey)).fingerprint).toBe(two.fingerprint);
		await expect(addKey('deploy', one.publicKey)).rejects.toThrow(/already present/);
	});

	it('lists shell users with sudo and key counts, installs fail2ban and bans', async () => {
		const users = await listShellUsers();
		expect(users.map((u) => [u.name, u.sudo, u.keys])).toEqual([
			['root', true, 0],
			['atc', true, 1],
			['deploy', false, 0]
		]);
		const job = installFail2ban();
		await new Promise<void>((r) => {
			const t = setInterval(() => {
				if (job.status !== 'running') {
					clearInterval(t);
					r();
				}
			}, 5);
		});
		expect(job.status).toBe('ok');
		await banIp('sshd', '203.0.113.9', false);
		const st = await fail2banStatus();
		expect(st.active).toBe(true);
		expect(st.jails[0].bannedIps).toEqual(['203.0.113.9']);
		expect(securityFindings(await firewallStatus(), await sshConfig(), st)).toEqual([
			'firewall_off',
			'ssh_password_on'
		]);
		const on = { ...(await firewallStatus()), active: true };
		expect(securityFindings(on, await sshConfig(), st, [{}])).toContain('docker_ports_open');
	});
});
