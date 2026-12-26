import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	addFirewallRule,
	addKey,
	createShellUser,
	firewallStatus,
	listShellUsers,
	securityFindings,
	setFirewall,
	setSshConfig,
	sshConfig,
	fail2banStatus,
	installFail2ban,
	banIp,
	deleteFirewallRule,
	keepChange,
	undoChange
} from './security.js';
import { fakeSecurity, resetFakeSecurity } from './security-fake.js';
import { resetJobs } from '#lib/server/platform/jobs.js';
import { sshReach } from '#lib/shared/firewall.js';
import { generateEd25519 } from '#lib/server/git/ssh-keygen.js';

describe('security adapter', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetFakeSecurity();
		resetJobs();
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		vi.useRealTimers();
	});

	// audit 2026-12-23: a change that shut the administrator out stayed for good. The stand-in puts
	// the same changes on trial as the agent, so the pages and their tests see what a server shows.
	it('puts firewall changes that can shut somebody out on trial, like the agent', async () => {
		const findings = async () =>
			securityFindings(await firewallStatus(), await sshConfig(), await fail2banStatus());
		// while it is off a rule refuses nobody
		await addFirewallRule({ action: 'deny', port: '25', proto: 'tcp' });
		expect((await firewallStatus()).undo).toBeUndefined();
		await setFirewall(true);
		expect((await firewallStatus()).undo).toBeDefined();
		expect(await findings()).toContain('firewall_change_waiting');
		expect(await keepChange('firewall')).toEqual({ ok: true, kept: true });
		expect((await firewallStatus()).undo).toBeUndefined();
		expect(await findings()).not.toContain('firewall_change_waiting');
		expect(await keepChange('firewall')).toEqual({ ok: true, kept: false });

		// letting in shuts nobody out; refusing, and removing what lets in, may
		await addFirewallRule({ action: 'allow', port: '8080', proto: 'tcp' });
		expect((await firewallStatus()).undo).toBeUndefined();
		const kept = (await firewallStatus()).rules.map((r) => r.to);
		await addFirewallRule({ action: 'deny', port: '9000', proto: 'tcp' });
		const first = (await firewallStatus()).undo;
		expect(first).toBeDefined();
		expect(await deleteFirewallRule({ action: 'ALLOW', to: '8080/tcp', from: 'Anywhere' })).toBe(
			true
		);
		// both go back together, to the firewall somebody kept last
		expect(await undoChange('firewall')).toEqual({ ok: true, undone: true });
		const back = await firewallStatus();
		expect(back.rules.map((r) => r.to)).toEqual(kept);
		expect(back.undo).toBeUndefined();
		expect(back.undone).toMatchObject({ ok: true });
		expect(await undoChange('firewall')).toEqual({ ok: true, undone: false });
	});

	it('puts SSH settings that can shut somebody out on trial, and undoes them when the time is up', async () => {
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		const settle = async <T>(work: Promise<T>): Promise<T> => {
			await vi.advanceTimersByTimeAsync(50);
			return work;
		};
		// opening up shuts nobody out
		const open = await settle(setSshConfig({ permitRootLogin: 'yes' }));
		expect(open.undo).toBeUndefined();
		const moved = await settle(setSshConfig({ port: 2222 }));
		expect(moved.undo).toBeDefined();
		expect(Date.parse(moved.undo!.deadline) - Date.now()).toBeGreaterThan(9 * 60_000);
		expect(
			securityFindings(
				await settle(firewallStatus()),
				await settle(sshConfig()),
				await settle(fail2banStatus())
			)
		).toContain('ssh_change_waiting');
		// nobody kept it
		await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000);
		const back = await settle(sshConfig());
		expect(back).toMatchObject({ port: 22, permitRootLogin: 'yes' });
		expect(back.undo).toBeUndefined();
		expect(back.undone).toMatchObject({ ok: true });
		// a new trial starts without the outcome of the last one
		const again = await settle(setSshConfig({ port: 2200 }));
		expect(again.undone).toBeUndefined();
		expect((await settle(keepChange('ssh'))).kept).toBe(true);
		expect((await settle(sshConfig())).port).toBe(2200);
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
		expect(sshReach(st.rules, st.sshPorts)).toBe('open');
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
		expect(st.jails[0].bannedIps.at(-1)).toBe('203.0.113.9');
		expect(securityFindings(await firewallStatus(), await sshConfig(), st)).toEqual([
			'firewall_off',
			'ssh_password_on'
		]);
		const on = { ...(await firewallStatus()), active: true };
		expect(securityFindings(on, await sshConfig(), st, [{}])).toContain('docker_ports_open');
		// audit 2026-12-23: a list Docker did not give counted as an empty one
		expect(securityFindings(on, await sshConfig(), st, null)).toContain('docker_unread');
		expect(securityFindings(on, await sshConfig(), st, [])).not.toContain('docker_unread');
		const closed = { unguarded: [], known: true };
		// review 2026-12-25: guards nobody could read were no finding
		expect(securityFindings(on, await sshConfig(), st, [], { ...closed, known: false })).toContain(
			'vpn_ports_unread'
		);
		expect(securityFindings(on, await sshConfig(), st, [], closed)).not.toContain(
			'vpn_ports_unread'
		);
		// audit 2026-12-23: a guard the agent could not set was a line in its log and nothing else
		expect(
			securityFindings(on, await sshConfig(), st, [], { unguarded: ['5432/tcp'], known: true })
		).toContain('vpn_ports_unguarded');
		expect(securityFindings(on, await sshConfig(), st, [], closed)).not.toContain(
			'vpn_ports_unguarded'
		);
		// audit 2026-12-23: a panel opened over plain http was nowhere among the warnings
		expect(securityFindings(on, await sshConfig(), st, [], closed, true)[0]).toBe(
			'panel_plain_http'
		);
		expect(securityFindings(on, await sshConfig(), st, [], closed, false)).not.toContain(
			'panel_plain_http'
		);
	});
});

// quality review 2026-12-26: an account whose password could not be set stayed, without one, and
// the second try was told that the name is taken
it('a new account that cannot be finished is taken back', async () => {
	const calls: string[] = [];
	const removed: unknown[] = [];
	const refuses = (op: string, homeMade?: boolean) => ({
		call: ((name: string, params: { removeHome?: boolean }) => {
			calls.push(name);
			if (name === 'users.delete') removed.push(params.removeHome);
			return name === op
				? Promise.reject(new Error('no'))
				: Promise.resolve({ ok: true, homeMade });
		}) as never
	});
	const user = { name: 'new', password: 'a-long-password', sudo: true };
	await expect(
		createShellUser(user, { agent: refuses('users.setPassword', true) })
	).rejects.toThrow('no');
	expect(calls).toEqual(['users.create', 'users.setPassword', 'users.delete']);
	calls.length = 0;
	// security review 2026-12-27: a home folder that was there before stays
	for (const homeMade of [false, undefined])
		await expect(
			createShellUser(user, { agent: refuses('users.setSudo', homeMade) })
		).rejects.toThrow('no');
	expect(removed).toEqual([true, false, false]);
	calls.length = 0;
	// a name that is taken is somebody else's account
	await expect(createShellUser(user, { agent: refuses('users.create') })).rejects.toThrow('no');
	expect(calls).toEqual(['users.create']);
});
