import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const audits: { action: string; target?: string; all: string }[] = [];
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target?: string, ...rest: unknown[]) =>
		audits.push({ action, target, all: JSON.stringify([action, target, ...rest]) })
}));

const vpn = vi.hoisted(() => ({
	rules: [] as { kind: string }[],
	applied: 0,
	problem: null as string | null,
	ports: [] as string[]
}));
vi.mock('#lib/server/vpn/store.js', () => ({
	listRules: () => vpn.rules,
	getVpn: () => (vpn.rules.length ? { enabled: true } : undefined)
}));
vi.mock('#lib/server/vpn/apply.js', () => ({
	vpnOnlyPorts: () => Promise.resolve(vpn.ports),
	applyVpnSaid: () => (vpn.applied++, Promise.resolve(vpn.problem)),
	vpnWarning: (problem: string | null) => (problem ? { warning: `vpn: ${problem}` } : {})
}));

import {
	addKeyAction,
	addUserAction,
	generateKeyAction,
	addRuleAction,
	banAction,
	deleteRuleAction,
	deleteUserAction,
	fail2banConfigAction,
	firewallAction,
	installFail2banAction,
	keepChangeAction,
	passwordAction,
	removeKeyAction,
	sshAction,
	sudoAction,
	undoChangeAction
} from './security-actions.js';
import { setFirewall } from './security.js';
import { fakeAgent, fakeSecurity, resetFakeSecurity } from './security-fake.js';
import * as m from '#lib/paraglide/messages.js';
import { getJob, resetJobs } from '#lib/server/platform/jobs.js';

function event(fields: Record<string, string> = {}) {
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/security'),
		request: new Request('http://x/security', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent;
}
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOnewkeyforthetests deploy@ci';

describe('security actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		resetFakeSecurity();
		audits.length = 0;
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('turns the firewall on and off and audits both', async () => {
		expect(await firewallAction(event({ active: 'true' }))).toMatchObject({
			ok: true,
			active: true
		});
		expect(fakeSecurity().firewall.active).toBe(true);
		await firewallAction(event({ active: 'false' }));
		expect(audits.map((a) => a.action)).toEqual([
			'security.firewall.enable',
			'security.firewall.disable'
		]);
	});

	// regression: a change that shut the administrator out stayed for good
	it('keeps a change on trial, or puts the earlier settings back, and audits both', async () => {
		const move = () =>
			sshAction(
				event({
					port: '2222',
					permitRootLogin: 'prohibit-password',
					passwordAuthentication: 'true'
				})
			);
		vpn.applied = 0;
		vpn.rules = [];
		expect(await move()).toMatchObject({ ok: true });
		expect(await keepChangeAction(event({ area: 'ssh' }))).toMatchObject({
			kind: 'keepChange',
			ok: true,
			kept: true
		});
		expect(fakeSecurity().ssh.port).toBe(2222);
		// nothing waits any more: said, not an error
		expect(await keepChangeAction(event({ area: 'ssh' }))).toMatchObject({ ok: true, kept: false });
		expect(await undoChangeAction(event({ area: 'ssh' }))).toMatchObject({
			ok: true,
			undone: false
		});
		expect(vpn.applied).toBe(0);

		// with SSH only from the VPN, the guard follows the port back as it followed it there
		vpn.rules = [{ kind: 'ssh' }];
		await sshAction(
			event({ port: '2200', permitRootLogin: 'prohibit-password', passwordAuthentication: 'true' })
		);
		vpn.applied = 0;
		expect(await undoChangeAction(event({ area: 'ssh' }))).toMatchObject({
			kind: 'undoChange',
			ok: true,
			undone: true
		});
		expect(fakeSecurity().ssh.port).toBe(2222);
		expect(vpn.applied).toBe(1);
		expect(audits.map((a) => `${a.action} ${a.target}`).filter((a) => a.includes('undo'))).toEqual([
			'security.undo.keep ssh',
			'security.undo.keep ssh',
			'security.undo.now ssh',
			'security.undo.now ssh'
		]);
		// an area the panel does not know is refused before anything is asked
		expect(await keepChangeAction(event({ area: 'cron' }))).toMatchObject({ ok: false });
		expect(await undoChangeAction(event({ area: '' }))).toMatchObject({ ok: false });
	});

	// regression: the VPN-only guard stayed on the old port, so the new SSH port was open to everyone
	it('moves the VPN-only guard along with the SSH port', async () => {
		const change = (port: string) =>
			sshAction(
				event({ port, permitRootLogin: 'prohibit-password', passwordAuthentication: 'true' })
			);
		vpn.applied = 0;
		vpn.rules = [];
		expect(await change('2200')).toMatchObject({ ok: true });
		expect(vpn.applied).toBe(0);
		vpn.rules = [{ kind: 'ssh' }];
		expect(await change('2201')).toMatchObject({ ok: true });
		expect(vpn.applied).toBe(1);
	});

	it('validates rule fields and keeps the field errors', async () => {
		const bad = await addRuleAction(
			event({ action: 'allow', port: '80;ls', proto: 'tcp', from: 'nope', comment: '' })
		);
		expect(bad).toMatchObject({ ok: false });
		expect((bad as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty('port');
		expect((bad as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty('from');
		const ok = await addRuleAction(
			event({ action: 'allow', port: '8080', proto: 'tcp', from: '', comment: 'dev' })
		);
		expect(ok).toMatchObject({ ok: true });
		expect(fakeSecurity().firewall.rules.at(-1)).toMatchObject({ to: '8080/tcp', comment: 'dev' });
		expect(audits.map((a) => a.action)).toContain('security.firewall.rule.add');
		// an exception before it stays, and is said
		const inFront = { to: '8080/tcp', action: 'ALLOW' };
		vi.spyOn(fakeAgent, 'call').mockResolvedValueOnce({ ok: true, inFront });
		const behind = await addRuleAction(
			event({ action: 'deny', port: '8000:9000', proto: 'tcp', from: '', comment: '' })
		);
		expect((behind as { warning?: string }).warning).toContain('8080/tcp');
	});

	it('deletes a rule by what it says and refuses a vanished one', async () => {
		// the fake only lists rules while the firewall is on; enabling adds the ssh and web rules
		const second = () => fakeSecurity().firewall.rules[1];
		expect(
			await deleteRuleAction(event({ action: 'ALLOW IN', to: '80/tcp', from: 'Anywhere' }))
		).toMatchObject({ ok: false });
		await setFirewall(true);
		expect(fakeSecurity().firewall.rules).toHaveLength(2);
		const { action, to, from } = second();
		expect(await deleteRuleAction(event({ action, to, from }))).toMatchObject({ ok: true });
		expect(fakeSecurity().firewall.rules).toHaveLength(1);
		expect(await deleteRuleAction(event({ action, to, from }))).toMatchObject({ ok: false });
	});

	it('sends only the changed ssh settings and maps the lockout refusal', async () => {
		const refused = await sshAction(
			event({ port: '22', permitRootLogin: 'prohibit-password', passwordAuthentication: 'false' })
		);
		expect(refused).toMatchObject({ ok: true });
		expect(fakeSecurity().ssh.passwordAuthentication).toBe(false);
		fakeSecurity().ssh.passwordAuthentication = true;
		fakeSecurity().keys.atc = [];
		const noKey = await sshAction(
			event({ port: '22', permitRootLogin: 'prohibit-password', passwordAuthentication: 'false' })
		);
		expect(noKey).toMatchObject({ ok: false });
		expect((noKey as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty(
			'passwordAuthentication'
		);
		expect(
			await sshAction(
				event({ port: '22', permitRootLogin: 'prohibit-password', passwordAuthentication: 'true' })
			)
		).toMatchObject({ ok: false });
		expect(
			await sshAction(
				event({ port: '2222', permitRootLogin: 'no', passwordAuthentication: 'true' })
			)
		).toMatchObject({ ok: true });
		expect(fakeSecurity().ssh).toMatchObject({ port: 2222, permitRootLogin: 'no' });

		// "key only" for root is checked against root's own keys, not left to the user
		const rootless = await sshAction(
			event({ port: '2222', permitRootLogin: 'prohibit-password', passwordAuthentication: 'true' })
		);
		expect(rootless).toMatchObject({ ok: false });
		expect((rootless as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty(
			'permitRootLogin'
		);
		expect(fakeSecurity().ssh.permitRootLogin).toBe('no');
		fakeSecurity().keys.root = [
			{ type: 'ED25519', fingerprint: 'SHA256:root', bits: 256, comment: 'root@laptop' }
		];
		expect(
			await sshAction(
				event({
					port: '2222',
					permitRootLogin: 'prohibit-password',
					passwordAuthentication: 'true'
				})
			)
		).toMatchObject({ ok: true });
		expect(fakeSecurity().ssh.permitRootLogin).toBe('prohibit-password');
	});

	// regression: saved three times in a row, SSH was left down and the form only said "systemctl exited with 1"
	it('says that nobody can sign in when sshd starts with no settings at all', async () => {
		fakeSecurity().sshDown = true;
		const down = await sshAction(
			event({ port: '2222', permitRootLogin: 'prohibit-password', passwordAuthentication: 'true' })
		);
		expect(down).toMatchObject({ ok: false });
		expect(JSON.stringify(down)).toContain('systemctl status ssh.service');
		expect(fakeSecurity().ssh.port).toBe(22);
	});

	it('checks the password length and confirmation', async () => {
		const short = await passwordAction(
			event({ name: 'deploy', password: 'short', confirm: 'short' })
		);
		expect(short).toMatchObject({ ok: false });
		expect((short as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty(
			'password'
		);
		const mismatch = await passwordAction(
			event({ name: 'deploy', password: 'a-long-password-1', confirm: 'a-long-password-2' })
		);
		expect((mismatch as { fieldErrors: Record<string, string> }).fieldErrors).toHaveProperty(
			'confirm'
		);
		expect(
			await passwordAction(
				event({ name: 'deploy', password: 'a-long-password-1', confirm: 'a-long-password-1' })
			)
		).toMatchObject({ ok: true });
		expect(
			await passwordAction(
				event({ name: 'ghost', password: 'a-long-password-1', confirm: 'a-long-password-1' })
			)
		).toMatchObject({ ok: false });
		expect(JSON.stringify(audits)).not.toContain('a-long-password');
	});

	// regression: the password is a line of what `chpasswd` reads; a line end in it named a
	// second account
	it('refuses a password with a line end in it, for a new account too', async () => {
		const password = 'a-long-password-1\nroot:mine-now-123';
		const changed = await passwordAction(event({ name: 'deploy', password, confirm: password }));
		expect(changed).toMatchObject({
			ok: false,
			fieldErrors: { password: expect.any(String) as string }
		});
		const added = await addUserAction(
			event({ name: 'newcomer', password, confirm: password, sudo: 'false' })
		);
		expect(added).toMatchObject({
			ok: false,
			fieldErrors: { password: expect.any(String) as string }
		});
		expect(fakeSecurity().users.map((u) => u.name)).not.toContain('newcomer');
		expect(audits).toEqual([]);
	});

	it('grants sudo and protects root and the last sudo user', async () => {
		expect(await sudoAction(event({ name: 'deploy', sudo: 'true' }))).toMatchObject({ ok: true });
		expect(await sudoAction(event({ name: 'deploy', sudo: 'false' }))).toMatchObject({ ok: true });
		expect(await sudoAction(event({ name: 'atc', sudo: 'false' }))).toMatchObject({ ok: false });
		expect(await sudoAction(event({ name: 'root', sudo: 'false' }))).toMatchObject({ ok: false });
	});

	// regression: root counted as a way in with root login off, and the last administrator
	// could be deleted
	it('keeps one administrator who can sign in over SSH', async () => {
		const f = fakeSecurity();
		f.ssh.permitRootLogin = 'no';
		f.keys.root = [{ type: 'ED25519', fingerprint: 'SHA256:root', bits: 256, comment: '' }];
		expect(await deleteUserAction(event({ name: 'atc' }))).toMatchObject({ ok: false });
		expect(f.users.map((u) => u.name)).toContain('atc');
		f.ssh.permitRootLogin = 'prohibit-password';
		f.ssh.passwordAuthentication = false;
		f.keys.atc = [];
		expect(
			await sshAction(event({ port: '22', permitRootLogin: 'no', passwordAuthentication: 'false' }))
		).toMatchObject({ ok: false });
		expect(f.ssh.permitRootLogin).toBe('prohibit-password');
		expect(await deleteUserAction(event({ name: 'atc' }))).toMatchObject({ ok: true });
	});

	// regression: turning the firewall on again cut the VPN or put stale rules in force
	it('brings the VPN rules up to date and refuses to shut SSH when the firewall goes on', async () => {
		vpn.rules = [{ kind: 'port' }];
		vpn.applied = 0;
		expect(await firewallAction(event({ active: 'true' }))).toMatchObject({ ok: true });
		expect(vpn.applied).toBe(1);
		// regression: ports meant for the VPN alone stood open to everyone
		vpn.ports = ['51000/tcp', '9000/udp'];
		expect(await firewallAction(event({ active: 'false' }))).toMatchObject({
			ok: false,
			error: m.security_error_firewall_vpn_ports({ ports: '51000/tcp, 9000/udp' })
		});
		expect(fakeSecurity().firewall.active).toBe(true);
		vpn.ports = [];
		expect(await firewallAction(event({ active: 'false' }))).toMatchObject({ ok: true });
		expect(vpn.applied).toBe(1);
		vpn.rules = [];
		fakeSecurity().firewall.rules = [
			{
				num: 1,
				to: '22/tcp',
				action: 'DENY',
				direction: 'IN',
				from: 'Anywhere',
				v6: false,
				comment: null
			}
		];
		expect(await firewallAction(event({ active: 'true' }))).toMatchObject({
			ok: false,
			error: expect.stringContaining('ufw delete deny 22/tcp') as string
		});
		expect(fakeSecurity().firewall.active).toBe(false);
	});

	it('makes a key pair, adds the public half and hands the private half back only', async () => {
		const out = (await generateKeyAction(event({ user: 'deploy' }))) as Record<string, unknown>;
		expect(out).toMatchObject({ ok: true, fileName: 'id_ed25519_x_deploy' });
		expect(out.privateKey).toMatch(/^-----BEGIN OPENSSH PRIVATE KEY-----/);
		const keys = fakeSecurity().keys.deploy;
		expect(keys).toHaveLength(1);
		expect(keys[0].fingerprint).toBe(out.fingerprint);
		expect(audits).toEqual([
			expect.objectContaining({ action: 'security.ssh.key.generate', target: 'deploy' })
		]);
		expect(audits[0].all).not.toContain('PRIVATE KEY');
		expect(await generateKeyAction(event({ user: 'nobody-here' }))).toMatchObject({ ok: false });
	});

	it('adds and removes keys and refuses a lockout', async () => {
		expect(await addKeyAction(event({ user: 'deploy', key: KEY }))).toMatchObject({ ok: true });
		expect(fakeSecurity().keys.deploy).toHaveLength(1);
		expect(
			await addKeyAction(event({ user: 'deploy', key: 'not a key at all, really not' }))
		).toMatchObject({
			ok: false,
			fieldErrors: { key: expect.stringContaining('ssh') as string }
		});
		// the same key twice is no broken key
		expect(await addKeyAction(event({ user: 'deploy', key: KEY }))).toMatchObject({
			ok: false,
			fieldErrors: { key: m.security_error_key_there() }
		});
		const fingerprint = fakeSecurity().keys.atc[0].fingerprint;
		// password login on: removing is fine
		expect(
			await removeKeyAction(
				event({ user: 'deploy', fingerprint: fakeSecurity().keys.deploy[0].fingerprint })
			)
		).toMatchObject({ ok: true });
		fakeSecurity().ssh.passwordAuthentication = false;
		expect(await removeKeyAction(event({ user: 'atc', fingerprint }))).toMatchObject({ ok: false });
		expect(fakeSecurity().keys.atc).toHaveLength(1);
	});

	it('installs fail2ban as a job, saves its config and bans', async () => {
		const started = installFail2banAction(event());
		expect(started).toMatchObject({ ok: true });
		const job = getJob((started as unknown as { jobId: string }).jobId)!;
		await vi.waitFor(() => expect(job.status).toBe('ok'));
		expect(installFail2banAction(event())).toMatchObject({ ok: true });
		const bad = await fail2banConfigAction(event({ maxretry: '0', findtime: 'x', bantime: '1h' }));
		expect(bad).toMatchObject({ ok: false });
		expect(
			await fail2banConfigAction(event({ maxretry: '3', findtime: '5m', bantime: '2h' }))
		).toMatchObject({ ok: true });
		expect(fakeSecurity().fail2ban.config).toEqual({
			maxretry: 3,
			findtime: '5m',
			bantime: '2h',
			ignoreip: []
		});
		// the never-banned list: addresses and networks only, and one banned now is let in
		const badList = await fail2banConfigAction(
			event({ maxretry: '3', findtime: '5m', bantime: '2h', ignoreip: '10.0.0.1\nnot-an-ip' })
		);
		expect(badList).toMatchObject({ ok: false });
		expect((badList as { fieldErrors?: Record<string, string> }).fieldErrors?.ignoreip).toContain(
			'not-an-ip'
		);
		fakeSecurity().fail2ban.banned.push('2.57.121.112');
		expect(
			await fail2banConfigAction(
				event({
					maxretry: '3',
					findtime: '5m',
					bantime: '2h',
					ignoreip: '2.57.121.112\n10.0.0.0/24, 2.57.121.112'
				})
			)
		).toMatchObject({ ok: true });
		expect(fakeSecurity().fail2ban.config?.ignoreip).toEqual(['2.57.121.112', '10.0.0.0/24']);
		expect(fakeSecurity().fail2ban.banned).not.toContain('2.57.121.112');
		expect(await banAction(event({ jail: 'sshd', ip: 'bad', unban: 'false' }))).toMatchObject({
			ok: false
		});
		expect(
			await banAction(event({ jail: 'sshd', ip: '203.0.113.9', unban: 'false' }))
		).toMatchObject({ ok: true });
		expect(fakeSecurity().fail2ban.banned.at(-1)).toBe('203.0.113.9');
		await banAction(event({ jail: 'sshd', ip: '203.0.113.9', unban: 'true' }));
		expect(fakeSecurity().fail2ban.banned).not.toContain('203.0.113.9');
	});
});
