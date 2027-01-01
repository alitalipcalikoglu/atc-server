// regression: a new SSH port behind a firewall of the provider, or a rule that closed the way
// the administrator came in by, stayed for good. Such a change is on trial now (undo.ts); here the
// ops that make them, with the system's files in a folder of the test.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
	root: '',
	restarts: [] as boolean[],
	restartFails: false,
	opened: [] as number[],
	/** What `fail2ban-client -t` and `reload` say, and what was asked of it. */
	jail: { refuses: '', reloadFails: false, testEnds: false, asked: [] as string[] },
	/** `sshd -t` ends without an answer (out of time, cancelled). */
	sshdTestEnds: false,
	/** `sshd -T` says nothing. */
	sshdSilent: false,
	fail2banOff: false,
	firewall: {
		active: true,
		rules: [] as {
			num: number;
			to: string;
			action: string;
			direction: string;
			from: string;
			v6: boolean;
			comment: string | null;
		}[],
		allowed: [] as number[],
		restored: [] as unknown[],
		addFails: false,
		/** The rule goes for IPv6 only, as when the second of two deletes fails. */
		removeFails: false,
		restoreFails: false,
		tagged: [] as { action: 'allow' | 'deny'; port: number; proto: 'tcp'; iface?: string }[]
	}
}));
// fail2ban is not on the machine of the test: its client answers from here
vi.mock('../exec.ts', async (actual) => {
	const real = await actual<typeof import('../exec.ts')>();
	const said = (code: number, stderr = '') => Promise.resolve({ code, stdout: '', stderr });
	return {
		...real,
		exec: ((cmd: string, args: string[], opts?: object) => {
			if (cmd === 'systemctl') {
				host.jail.asked.push(`systemctl ${args.join(' ')}`);
				if (args[0] === 'is-active') return said(host.fail2banOff ? 3 : 0);
				return host.jail.reloadFails && args[0] === 'restart'
					? Promise.reject(new Error('fail2ban.service failed'))
					: said(0);
			}
			if (cmd !== 'fail2ban-client') return real.exec(cmd, args, opts);
			host.jail.asked.push(args.join(' '));
			if (args[0] === '-t' && host.jail.testEnds) return Promise.reject(new Error('timed out'));
			if (args[0] === '-t') return host.jail.refuses ? said(255, host.jail.refuses) : said(0);
			if (args[0] === 'reload' && host.jail.reloadFails)
				return Promise.reject(new Error('reload failed'));
			return said(0);
		}) as typeof real.exec
	};
});
// the files of the system are somewhere else here: written through the stand-in below
vi.mock('../os/system-file.ts', () => import('../os/system-file.fake.ts'));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	// what belongs to the system is in the folder of the test
	const at = <P>(path: P): P =>
		typeof path === 'string' && /^\/(etc|root|home)\//.test(path)
			? (`${host.root}${path}` as P)
			: path;
	return {
		...real,
		open: ((path: string, flags?: unknown, mode?: number) =>
			real.open(at(path), flags as never, mode)) as typeof real.open,
		readFile: ((path: string, o?: unknown) =>
			real.readFile(at(path), o as never)) as typeof real.readFile,
		writeFile: ((path: string, data: string, o?: unknown) =>
			real.writeFile(at(path), data, o as never)) as typeof real.writeFile,
		mkdir: ((path: string, o?: unknown) => real.mkdir(at(path), o as never)) as typeof real.mkdir,
		readdir: ((path: string, o?: unknown) =>
			real.readdir(at(path), o as never)) as typeof real.readdir,
		chmod: ((path: string, mode: number) => real.chmod(at(path), mode)) as typeof real.chmod,
		rename: ((from: string, to: string) => real.rename(at(from), at(to))) as typeof real.rename,
		rm: ((path: string, o?: unknown) => real.rm(at(path), o as never)) as typeof real.rm
	};
});
/** `sshd -T` as the real one answers: its own defaults, and over them what the panel's file says. */
function sshdT(): string {
	const file = `${host.root}/etc/ssh/sshd_config.d/10-atc.conf`;
	const own = existsSync(file) ? readFileSync(file, 'utf8') : '';
	const get = (key: string, fallback: string) =>
		new RegExp(`^${key} (.+)$`, 'm').exec(own)?.[1] ?? fallback;
	return [
		`port ${get('Port', '22')}`,
		`permitrootlogin ${get('PermitRootLogin', 'yes')}`,
		`passwordauthentication ${get('PasswordAuthentication', 'yes')}`,
		'pubkeyauthentication yes',
		// the files of the test belong to whoever runs it
		'strictmodes no',
		''
	].join('\n');
}
vi.mock('../os/sshd.ts', () => {
	const restartSsh = (portChanged: boolean) => {
		host.restarts.push(portChanged);
		return host.restartFails ? Promise.reject(new Error('ssh.service failed')) : Promise.resolve();
	};
	return {
		sshd: (args: string[]) =>
			args[0] === '-t' && host.sshdTestEnds
				? Promise.reject(new Error('timed out'))
				: args[0] === '-T' && host.sshdSilent
					? Promise.reject(new Error('timed out'))
					: Promise.resolve({ code: 0, stderr: '', stdout: args[0] === '-T' ? sshdT() : '' }),
		restartSsh,
		restartSshOrGoBack: async (portChanged: boolean, restore: () => Promise<void>) => {
			try {
				await restartSsh(portChanged);
			} catch (e) {
				await restore();
				throw e;
			}
		},
		SSH_RULE: 'ssh (atc)',
		openSshPort: (port: number) => {
			host.opened.push(port);
			return Promise.resolve();
		}
	};
});
vi.mock('../os/index.ts', () => ({
	platform: () => ({
		adminGroup: 'sudo',
		ssh: { unit: 'ssh.service', socket: null, runtimeDir: `${host.root}/run/sshd` },
		firewall: {
			name: 'ufw',
			unit: 'ufw',
			status: () =>
				Promise.resolve({
					installed: true,
					active: host.firewall.active,
					defaultIncoming: 'deny',
					defaultOutgoing: 'allow',
					rules: host.firewall.active ? host.firewall.rules : []
				}),
			enable: () => {
				host.firewall.active = true;
				return Promise.resolve();
			},
			disable: () => {
				host.firewall.active = false;
				return Promise.resolve();
			},
			allow: (port: number) => {
				host.firewall.allowed.push(port);
				return Promise.resolve();
			},
			add: (rule: { action: string; port: string }) => {
				if (host.firewall.addFails) return Promise.reject(new Error('ufw: bad rule'));
				host.firewall.rules.push({
					num: host.firewall.rules.length + 1,
					to: rule.port,
					action: rule.action.toUpperCase(),
					direction: 'IN',
					from: 'Anywhere',
					v6: false,
					comment: null
				});
				return Promise.resolve({ inFront: null });
			},
			remove: (num: number) => {
				if (host.firewall.removeFails) {
					host.firewall.rules = host.firewall.rules.filter((r) => !r.v6);
					return Promise.reject(new Error('ufw: locked'));
				}
				host.firewall.rules = host.firewall.rules.filter((r) => r.num !== num);
				return Promise.resolve();
			},
			snapshot: () =>
				Promise.resolve({ active: host.firewall.active, rules: [...host.firewall.rules] }),
			restore: (snapshot: unknown) => {
				if (host.firewall.restoreFails) return Promise.reject(new Error('ufw: still locked'));
				host.firewall.restored.push(snapshot);
				const { active, rules } = snapshot as Pick<typeof host.firewall, 'active' | 'rules'>;
				Object.assign(host.firewall, { active, rules: [...rules] });
				return Promise.resolve();
			},
			tagged: () => Promise.resolve(host.firewall.tagged),
			setTagged: (_tag: string, rules: typeof host.firewall.tagged) => {
				host.firewall.tagged = [...rules];
				return Promise.resolve();
			}
		}
	})
}));

import './firewall.ts';
import './ssh.ts';
import { callOp } from './op-call.ts';
import { keep, setUndoTimers } from '../undo.ts';

const base = mkdtempSync(join(tmpdir(), 'atc-sec-undo-'));
afterAll(() => {
	setUndoTimers(null);
	rmSync(base, { recursive: true, force: true });
});
let n = 0;
beforeEach(async () => {
	for (const area of ['ssh', 'firewall'] as const) await keep(area);
	host.root = join(base, String(++n));
	for (const d of ['etc/ssh/sshd_config.d', 'home/admin/.ssh', 'undo'])
		mkdirSync(join(host.root, d), { recursive: true });
	process.env.ATC_UNDO_DIR = join(host.root, 'undo');
	process.env.ATC_UNDO_RETRY_MS = '1';
	setUndoTimers({ start: () => Promise.resolve(), stop: () => Promise.resolve() });
	writeFileSync(
		join(host.root, 'etc/passwd'),
		// the key file made below is the account's own only under the number the tests run with
		`root:x:0:0:root:/root:/bin/bash\nadmin:x:${process.getuid!()}:1000::/home/admin:/bin/bash\n`
	);
	writeFileSync(join(host.root, 'etc/group'), 'sudo:x:27:admin\nadmin:x:1000:\n');
	writeFileSync(join(host.root, 'etc/shadow'), 'root:*:1:0:::::\nadmin:$y$j9T$abc$def:1:0:::::\n');
	// a key of the administrator's: without one, turning passwords off is refused before any trial
	execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(host.root, 'key')]);
	writeFileSync(
		join(host.root, 'home/admin/.ssh/authorized_keys'),
		readFileSync(join(host.root, 'key.pub'))
	);
	Object.assign(host, { restarts: [], restartFails: false, opened: [], sshdTestEnds: false });
	host.fail2banOff = false;
	host.jail = { refuses: '', reloadFails: false, testEnds: false, asked: [] };
	host.firewall = {
		active: true,
		rules: [],
		allowed: [],
		restored: [],
		addFails: false,
		removeFails: false,
		restoreFails: false,
		tagged: []
	};
});
const dropin = () => {
	const file = join(host.root, 'etc/ssh/sshd_config.d/10-atc.conf');
	return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

describe('SSH settings on trial', () => {
	// regression: only a refusal took the file back. A check that ran out of time left
	// settings nobody had tried on disk, and the next start of SSH would have used them
	it('leave no file behind when their check ends without an answer', async () => {
		host.sshdTestEnds = true;
		await expect(callOp('ssh.config.set', { port: 2222 })).rejects.toThrow('timed out');
		expect(dropin()).toBeNull();
		expect(host.restarts).toEqual([]);
		expect((await callOp('ssh.config', {})).undo).toBeUndefined();
	});

	it('come back as they were when the new port is not kept', async () => {
		const set = await callOp('ssh.config.set', { port: 2222 });
		expect(set.port).toBe(2222);
		expect(set.undo?.deadline).toBeDefined();
		expect(dropin()).toContain('Port 2222');
		expect((await callOp('ssh.config', {})).undo).toEqual(set.undo);
		host.restarts.length = 0;
		expect(await callOp('undo.now', { area: 'ssh' })).toEqual({ ok: true, undone: true });
		// the panel had no file of its own before: none again, and SSH is moved back
		expect(dropin()).toBeNull();
		expect(host.restarts).toEqual([true]);
		// the way back in is let through the firewall, whatever happened to its rule since
		expect(host.firewall.allowed).toEqual([22]);
		const now = await callOp('ssh.config', {});
		expect(now.port).toBe(22);
		expect(now.undo).toBeUndefined();
		expect(now.undone).toMatchObject({ ok: true });
	});

	it('stay when they are kept', async () => {
		await callOp('ssh.config.set', { port: 2222, passwordAuthentication: false });
		expect(await callOp('undo.keep', { area: 'ssh' })).toEqual({ ok: true, kept: true });
		const now = await callOp('ssh.config', {});
		expect(now).toMatchObject({ port: 2222, passwordAuthentication: false });
		expect(now.undo).toBeUndefined();
		expect(await callOp('undo.now', { area: 'ssh' })).toEqual({ ok: true, undone: false });
		expect(dropin()).toContain('Port 2222');
	});

	it('go back to what was kept last when two changes followed each other', async () => {
		await callOp('ssh.config.set', { permitRootLogin: 'no' });
		await callOp('undo.keep', { area: 'ssh' });
		const kept = dropin();
		await callOp('ssh.config.set', { port: 2222 });
		await callOp('ssh.config.set', { port: 2200, passwordAuthentication: false });
		await callOp('undo.now', { area: 'ssh' });
		expect(dropin()).toBe(kept);
		expect(await callOp('ssh.config', {})).toMatchObject({
			port: 22,
			permitRootLogin: 'no',
			passwordAuthentication: true
		});
	});

	it('are behind the VPN again when they were before, not open to everybody', async () => {
		const guard = (port: number) => [
			{ action: 'allow' as const, port: 51820, proto: 'tcp' as const },
			{ action: 'allow' as const, port, proto: 'tcp' as const, iface: 'wg0' },
			{ action: 'deny' as const, port, proto: 'tcp' as const }
		];
		host.firewall.tagged = guard(22);
		await callOp('ssh.config.set', { port: 2222 });
		// the panel moves the guard along with the port
		host.firewall.tagged = guard(2222);
		await callOp('undo.now', { area: 'ssh' });
		expect(host.firewall.tagged).toEqual(guard(22));
	});

	it('are not put behind the VPN when they were not: a guard of that port is another rule', async () => {
		const other = [{ action: 'deny' as const, port: 2222, proto: 'tcp' as const }];
		host.firewall.tagged = other;
		await callOp('ssh.config.set', { port: 2222 });
		await callOp('undo.now', { area: 'ssh' });
		expect(host.firewall.tagged).toEqual(other);
	});

	it('are not on trial when the change shuts nobody out', async () => {
		await callOp('ssh.config.set', { passwordAuthentication: false });
		await callOp('undo.keep', { area: 'ssh' });
		const open = await callOp('ssh.config.set', { passwordAuthentication: true });
		expect(open.passwordAuthentication).toBe(true);
		expect(open.undo).toBeUndefined();
	});

	it('are not on trial when SSH did not take them', async () => {
		host.restartFails = true;
		await expect(callOp('ssh.config.set', { port: 2222 })).rejects.toThrow('ssh.service failed');
		expect(dropin()).toBeNull();
		expect((await callOp('ssh.config', {})).undo).toBeUndefined();
		// a change that waits is not lost over a later one that failed
		host.restartFails = false;
		const first = await callOp('ssh.config.set', { port: 2222 });
		host.restartFails = true;
		await expect(callOp('ssh.config.set', { port: 2200 })).rejects.toThrow();
		expect((await callOp('ssh.config', {})).undo).toEqual(first.undo);
	});
});

describe('firewall changes on trial', () => {
	const status = () => callOp('firewall.status', {});
	const deny = { action: 'deny', port: '443', proto: 'tcp' } as const;

	it('are a rule that refuses, a rule that let in and is removed, and turning it on', async () => {
		await callOp('firewall.rule.add', { action: 'allow', port: '8080', proto: 'tcp' });
		await callOp('firewall.rule.add', { action: 'limit', port: '22', proto: 'tcp' });
		expect((await status()).undo).toBeUndefined();
		await callOp('firewall.rule.add', deny);
		expect((await status()).undo).toBeDefined();
		await callOp('undo.keep', { area: 'firewall' });

		// removing what refuses shuts nobody out; removing what lets in may
		await callOp('firewall.rule.delete', { num: 3 });
		expect((await status()).undo).toBeUndefined();
		await callOp('firewall.rule.delete', { num: 1 });
		expect((await status()).undo).toBeDefined();
		await callOp('undo.keep', { area: 'firewall' });

		await callOp('firewall.set', { active: true });
		expect((await status()).undo).toBeUndefined();
		await callOp('firewall.set', { active: false });
		expect((await status()).undo).toBeUndefined();
		await callOp('firewall.set', { active: true });
		expect((await status()).undo).toBeDefined();
	});

	it('are none while the firewall is off: its rules refuse nobody', async () => {
		host.firewall.active = false;
		await callOp('firewall.rule.add', deny);
		expect((await status()).undo).toBeUndefined();
	});

	it('bring the firewall back as it was before the first of them', async () => {
		await callOp('firewall.rule.add', { action: 'allow', port: '8080', proto: 'tcp' });
		const before = { active: true, rules: [...host.firewall.rules] };
		await callOp('firewall.rule.add', deny);
		await callOp('firewall.rule.delete', { num: 1 });
		expect(await callOp('undo.now', { area: 'firewall' })).toEqual({ ok: true, undone: true });
		expect(host.firewall.restored).toEqual([before]);
		const now = await status();
		expect(now.undo).toBeUndefined();
		expect(now.undone).toMatchObject({ ok: true });
		// announced by the panel: the page goes on saying it, the ping does not
		await callOp('undo.ack', { area: 'firewall' });
		expect((await status()).undone).toMatchObject({ ok: true });
	});

	it('are not on trial when the change was refused', async () => {
		host.firewall.addFails = true;
		await expect(callOp('firewall.rule.add', deny)).rejects.toThrow('ufw: bad rule');
		expect((await status()).undo).toBeUndefined();
	});

	// regression: the older rule about the same port goes first, and the new one was then refused:
	// the port was left without any
	it('puts the rules back when one that lets in could not be added', async () => {
		host.firewall.addFails = true;
		await expect(callOp('firewall.rule.add', { ...deny, action: 'allow' })).rejects.toThrow(
			'ufw: bad rule'
		);
		expect(host.firewall.restored).toHaveLength(1);
		expect((await status()).undo).toBeUndefined();
	});

	const ssh = (v6: boolean) => ({
		num: v6 ? 2 : 1,
		to: '22/tcp',
		action: 'ALLOW',
		direction: 'IN',
		from: 'Anywhere',
		v6,
		comment: null
	});
	// regression: a rule is deleted for IPv6 and for IPv4 by itself. When the second failed the trial
	// was called off as if nothing had changed, and the way in over IPv6 was gone for good
	it('are put back at once when they end half way, or stay on trial when that fails too', async () => {
		host.firewall.rules = [ssh(false), ssh(true)];
		host.firewall.removeFails = true;
		await expect(callOp('firewall.rule.delete', { num: 1 })).rejects.toThrow('ufw: locked');
		expect(host.firewall.rules).toHaveLength(2);
		expect((await status()).undo).toBeUndefined();

		host.firewall.restoreFails = true;
		await expect(callOp('firewall.rule.delete', { num: 1 })).rejects.toThrow('ufw: locked');
		expect(host.firewall.rules).toHaveLength(1);
		expect((await status()).undo).toBeDefined();
		host.firewall.restoreFails = false;
		await callOp('undo.now', { area: 'firewall' });
		expect(host.firewall.rules).toHaveLength(2);
	});

	// regression: its trial ended five minutes later and turned the firewall on again
	it('end when the firewall is turned off on purpose', async () => {
		await callOp('firewall.rule.add', deny);
		await callOp('firewall.set', { active: false });
		expect((await status()).undo).toBeUndefined();
		expect(await callOp('undo.now', { area: 'firewall' })).toEqual({ ok: true, undone: false });
		expect(host.firewall.active).toBe(false);
	});

	// regression: SSH moved while a rule was on trial. The firewall from before knew nothing of the
	// new port, and nobody could sign in any more
	it('leave SSH reachable on the port it moved to meanwhile, and name what went with them', async () => {
		host.firewall.rules = [ssh(false)];
		await callOp('firewall.rule.add', deny);
		await callOp('ssh.config.set', { port: 2222 });
		await callOp('undo.keep', { area: 'ssh' });
		await callOp('firewall.rule.add', { action: 'allow', port: '8080', proto: 'tcp' });
		await callOp('undo.now', { area: 'firewall' });
		expect(host.firewall.rules.map((r) => `${r.action} ${r.to}`)).toEqual([
			'ALLOW 22/tcp',
			'ALLOW 2222'
		]);
		expect((await status()).undone).toMatchObject({ ok: true, gone: ['DENY 443', 'ALLOW 8080'] });
	});

	// regression: the end of any trial opened SSH to everybody on a server whose owner had shut it
	it('do not open an SSH port that was shut before the trial', async () => {
		host.firewall.rules = [];
		await callOp('firewall.rule.add', deny);
		await callOp('undo.now', { area: 'firewall' });
		expect(host.firewall.rules).toEqual([]);

		// nor one that could not be read then: "not known" is not "none"
		host.sshdSilent = true;
		await callOp('firewall.rule.add', deny);
		host.sshdSilent = false;
		await callOp('undo.now', { area: 'firewall' });
		expect(host.firewall.rules).toEqual([]);
	});
});

// regression: SSH put its file back when it was refused, fail2ban did not
describe('fail2ban settings that are refused', () => {
	const jail = () => {
		const file = join(host.root, 'etc/fail2ban/jail.d/atc.local');
		return existsSync(file) ? readFileSync(file, 'utf8') : null;
	};
	const settings = { maxretry: 5, findtime: '10m', bantime: '1h', ignoreip: [] };

	it('leave the file as it was: the one of before, or none', async () => {
		host.jail.refuses = 'ERROR: bad value';
		await expect(callOp('fail2ban.config.set', settings)).rejects.toThrow('bad value');
		expect(jail()).toBeNull();
		expect(host.jail.asked).not.toContain('reload');

		host.jail.refuses = '';
		await callOp('fail2ban.config.set', settings);
		const kept = jail();
		expect(kept).toContain('maxretry = 5');
		expect(host.jail.asked).toContain('reload');

		host.jail.refuses = 'ERROR: bad value';
		await expect(callOp('fail2ban.config.set', { ...settings, maxretry: 9 })).rejects.toThrow();
		expect(jail()).toBe(kept);
	});

	it('are taken back too when the service does not come up with them', async () => {
		await callOp('fail2ban.config.set', settings);
		const kept = jail();
		host.jail.reloadFails = true;
		await expect(callOp('fail2ban.config.set', { ...settings, maxretry: 9 })).rejects.toThrow(
			'fail2ban.service failed'
		);
		expect(jail()).toBe(kept);
	});

	// regression: saving the settings of a fail2ban that was switched off started it
	it('are written and checked for one that is off, which stays off', async () => {
		host.fail2banOff = true;
		await callOp('fail2ban.config.set', { ...settings, ignoreip: ['203.0.113.7'] });
		expect(jail()).toContain('203.0.113.7');
		expect(host.jail.asked).toEqual(['-t', 'systemctl is-active fail2ban']);
	});

	it('leave no file behind when their check ends without an answer', async () => {
		host.jail.testEnds = true;
		await expect(callOp('fail2ban.config.set', settings)).rejects.toThrow('timed out');
		expect(jail()).toBeNull();
	});
});
