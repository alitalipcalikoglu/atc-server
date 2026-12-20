// Host access controls: the firewall, sshd settings and authorized keys, fail2ban. Everything goes
// through execFile with argv arrays; the lockout guards (SSH allowed before the firewall starts, no
// password login off without a sudo user that has a key) live in the agent, not in the UI. Research:
// docs/research/security-misc.md.
import { mkdir, readFile, writeFile, chmod, chown, rename } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { exists, hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { restartSsh, sshd } from '../os/sshd.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { parsePasswd } from './users.ts';
import { invalidateIds } from './fs.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams, OpResult, SshConfig } from '../../../src/lib/shared/agent/ops.ts';

export const SSHD_DROPIN = '/etc/ssh/sshd_config.d/10-atc.conf';
export const JAIL_FILE = '/etc/fail2ban/jail.d/atc.local';

// ---- pure parsers (unit-tested) ------------------------------------------------------------------
/** `sshd -T` output: lowercase `key value` lines. */
/** sshd -T prints the legacy spelling `without-password`; the panel only knows `prohibit-password`. */
function normalizeRootLogin(value: string | undefined): string {
	if (!value || value === 'without-password') return 'prohibit-password';
	return value;
}

/**
 * `sshd -T`: the settings in force. sshd may listen on several ports (a `port` line each) or on ones
 * named only in ListenAddress, so the `listenaddress` lines decide. No port at all is an error: a
 * guessed 22 would guard or open the wrong one.
 */
export function parseSshdT(text: string): Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey'> {
	const set: number[] = [];
	const listening: number[] = [];
	const map = new Map<string, string>();
	for (const line of text.split('\n')) {
		const i = line.indexOf(' ');
		if (i <= 0) continue;
		const key = line.slice(0, i);
		const value = line.slice(i + 1).trim();
		map.set(key, value);
		if (key === 'port') set.push(Number(value));
		else if (key === 'listenaddress') {
			const p = /:(\d+)(?:\s|$)/.exec(value)?.[1];
			if (p) listening.push(Number(p));
		}
	}
	const all = [...new Set(listening.length ? listening : set)].filter((p) => p > 0);
	const port = set.find((p) => all.includes(p)) ?? all[0];
	if (port === undefined) throw new AgentError('exec_failed', 'sshd -T names no port');
	return {
		port,
		ports: [port, ...all.filter((p) => p !== port)],
		permitRootLogin: normalizeRootLogin(map.get('permitrootlogin')),
		passwordAuthentication: map.get('passwordauthentication') !== 'no',
		pubkeyAuthentication: map.get('pubkeyauthentication') !== 'no'
	};
}

/** The drop-in sshd_config fragment for the chosen settings. */
export function sshdDropin(c: {
	port: number;
	permitRootLogin: string;
	passwordAuthentication: boolean;
}): string {
	return [
		'# Written by ATC Server; edit through the panel.',
		`Port ${c.port}`,
		`PermitRootLogin ${c.permitRootLogin}`,
		`PasswordAuthentication ${c.passwordAuthentication ? 'yes' : 'no'}`,
		`KbdInteractiveAuthentication ${c.passwordAuthentication ? 'yes' : 'no'}`,
		'PubkeyAuthentication yes',
		''
	].join('\n');
}

/** `ssh-keygen -lf` line: `256 SHA256:xxxx comment (ED25519)`. */
export function parseKeygenLine(
	line: string
): { bits: number; fingerprint: string; comment: string; type: string } | null {
	const m = /^(\d+)\s+(\S+)\s+(.*?)\s+\((\w[\w-]*)\)\s*$/.exec(line.trim());
	if (!m) return null;
	return {
		bits: Number(m[1]),
		fingerprint: m[2]!,
		comment: m[3] === 'no comment' ? '' : m[3]!,
		type: m[4]!
	};
}

/** `fail2ban-client status <jail>` text. */
export function parseJailStatus(
	name: string,
	text: string
): OpResult<'fail2ban.status'>['jails'][number] {
	const num = (label: string) => Number(new RegExp(`${label}:\\s*(\\d+)`).exec(text)?.[1] ?? 0);
	const banned = /Banned IP list:\s*(.*)$/m.exec(text)?.[1]?.trim() ?? '';
	return {
		name,
		currentlyFailed: num('Currently failed'),
		totalFailed: num('Total failed'),
		currentlyBanned: num('Currently banned'),
		totalBanned: num('Total banned'),
		bannedIps: banned ? banned.split(/\s+/) : []
	};
}

export function parseJailList(text: string): string[] {
	const m = /Jail list:\s*(.*)$/m.exec(text);
	return m?.[1]
		? m[1]
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean)
		: [];
}

export function jailLocal(c: OpParams<'fail2ban.config.set'>, sshPorts: readonly number[]): string {
	return [
		'# Written by ATC Server; edit through the panel.',
		'[sshd]',
		'enabled  = true',
		'backend  = systemd',
		`port     = ${sshPorts.join(',')}`,
		`maxretry = ${c.maxretry}`,
		`findtime = ${c.findtime}`,
		`bantime  = ${c.bantime}`,
		...(c.ignoreip.length ? [`ignoreip = ${[...LOOPBACK, ...c.ignoreip].join(' ')}`] : []),
		''
	].join('\n');
}
/** fail2ban's own default for `ignoreip`; written first so setting the option keeps it. */
const LOOPBACK = ['127.0.0.1/8', '::1'];

export function parseJailLocal(text: string): OpParams<'fail2ban.config.set'> | null {
	const get = (k: string) => new RegExp(`^${k}\\s*=\\s*(\\S+)`, 'm').exec(text)?.[1];
	const maxretry = get('maxretry');
	const findtime = get('findtime');
	const bantime = get('bantime');
	if (!maxretry || !findtime || !bantime) return null;
	const ignoreip = (/^ignoreip\s*=\s*(.*)$/m.exec(text)?.[1] ?? '')
		.split(/[\s,]+/)
		.filter((ip) => ip && !LOOPBACK.includes(ip));
	return { maxretry: Number(maxretry), findtime, bantime, ignoreip };
}

// ---- helpers ---------------------------------------------------------------------------------------
async function sshdConfig(): Promise<Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey'>> {
	return parseSshdT((await sshd(['-T'])).stdout);
}

async function sudoUsers(): Promise<string[]> {
	const group = await readFile('/etc/group', 'utf8');
	const names = new Set<string>(['root']);
	for (const line of group.split('\n')) {
		const [g, , , members] = line.split(':');
		if ((g === 'sudo' || g === 'admin' || g === 'wheel') && members)
			for (const m of members.split(',')) if (m) names.add(m);
	}
	return [...names];
}

async function authorizedKeysPath(
	user: string
): Promise<{ path: string; uid: number; gid: number; home: string }> {
	const u = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((x) => x.name === user);
	if (!u) throw new AgentError('not_found', `user ${user} not found`);
	return { path: `${u.home}/.ssh/authorized_keys`, uid: u.uid, gid: u.gid, home: u.home };
}

async function listKeys(user: string): Promise<OpResult<'ssh.keys.list'>['keys']> {
	const { path } = await authorizedKeysPath(user);
	const text = await readFile(path, 'utf8').catch(() => '');
	const keys: OpResult<'ssh.keys.list'>['keys'] = [];
	for (const line of text.split('\n')) {
		if (!line.trim() || line.startsWith('#')) continue;
		const r = await exec('ssh-keygen', ['-lf', '/dev/stdin'], {
			input: line + '\n',
			okCodes: [0, 255]
		}).catch(() => null);
		const parsed = r && r.code === 0 ? parseKeygenLine(r.stdout) : null;
		if (parsed) keys.push(parsed);
	}
	return keys;
}

async function sudoUsersWithKeys(): Promise<string[]> {
	const out: string[] = [];
	for (const u of await sudoUsers()) {
		const keys = await listKeys(u).catch(() => []);
		if (keys.length) out.push(u);
	}
	return out;
}

async function rootHasKey(): Promise<boolean> {
	return (await listKeys('root').catch(() => [])).length > 0;
}

async function writeRootFile(path: string, content: string, mode = 0o644): Promise<void> {
	const tmp = `${path}.tmp`;
	await writeFile(tmp, content, { mode });
	await chmod(tmp, mode);
	await rename(tmp, path);
}

// ---- users (extra) -----------------------------------------------------------------------------
defineOp('users.setPassword', async ({ name, password }) => {
	if (name === 'root') throw new AgentError('forbidden', 'root password is not managed here');
	await exec('chpasswd', [], { input: `${name}:${password}\n`, timeoutMs: 15_000 });
	return { ok: true as const };
});

defineOp('users.groups', async ({ name }) => {
	const r = await exec('id', ['-Gn', '--', name], { timeoutMs: 10_000 }).catch(() => {
		throw new AgentError('not_found', `user ${name} not found`);
	});
	const groups = r.stdout.trim().split(/\s+/).filter(Boolean);
	return {
		groups,
		sudo: groups.includes('sudo') || groups.includes('admin') || groups.includes('wheel')
	};
});

defineOp('users.setSudo', async ({ name, sudo }) => {
	if (name === 'root') throw new AgentError('forbidden', 'root is always privileged');
	const group = platform().adminGroup;
	if (sudo) await exec('usermod', ['-aG', group, '--', name], { timeoutMs: 15_000 });
	else await exec('gpasswd', ['-d', name, group], { timeoutMs: 15_000, okCodes: [0, 3] });
	invalidateIds();
	return { ok: true as const };
});

// ---- firewall ----------------------------------------------------------------------------------
async function firewallStatus(): Promise<OpResult<'firewall.status'>> {
	const { firewall } = platform();
	const sshPorts = await sshdConfig().then(
		(c) => c.ports,
		(err: unknown) => {
			log.warn({ err }, 'the SSH ports could not be read');
			return [];
		}
	);
	return { tool: firewall.name, ...(await firewall.status()), sshPorts };
}

defineOp('firewall.status', firewallStatus);

defineOp('firewall.set', async ({ active }) => {
	const { firewall } = platform();
	if (!(await firewall.status()).installed)
		throw new AgentError('not_found', `${firewall.name} is not installed`);
	if (active) {
		const { ports } = await sshdConfig();
		await firewall.enable(ports);
		log.warn({ ports }, 'firewall enabled');
	} else {
		await firewall.disable();
		log.warn('firewall disabled');
	}
	return { ok: true as const, active: (await firewall.status()).active };
});

defineOp('firewall.rule.add', async (rule) => {
	await platform().firewall.add(rule);
	return { ok: true as const };
});

defineOp('firewall.rule.delete', async ({ num }) => {
	await platform().firewall.remove(num);
	return { ok: true as const };
});

// ---- ssh ---------------------------------------------------------------------------------------
defineOp('ssh.config', async () => ({
	...(await sshdConfig()),
	sudoUsersWithKeys: await sudoUsersWithKeys(),
	rootHasKey: await rootHasKey()
}));

defineOp('ssh.config.set', async (p) => {
	const { firewall } = platform();
	const current = await sshdConfig();
	const next = {
		port: p.port ?? current.port,
		permitRootLogin: p.permitRootLogin ?? current.permitRootLogin,
		passwordAuthentication: p.passwordAuthentication ?? current.passwordAuthentication
	};
	const withKeys = await sudoUsersWithKeys();
	if (!next.passwordAuthentication && withKeys.length === 0)
		throw new AgentError(
			'forbidden',
			'no sudo user has an authorized key; password login stays on',
			{ reason: 'no_keys' }
		);
	const rootKey = await rootHasKey();
	if (
		p.permitRootLogin === 'prohibit-password' &&
		current.permitRootLogin !== 'prohibit-password' &&
		!rootKey
	)
		throw new AgentError(
			'forbidden',
			'root has no authorized key; key-only root login would let nobody in as root',
			{ reason: 'no_root_key' }
		);
	await mkdir('/etc/ssh/sshd_config.d', { recursive: true });
	const previous = await readFile(SSHD_DROPIN, 'utf8').catch(() => null);
	await writeRootFile(SSHD_DROPIN, sshdDropin(next));
	const restore = () => writeRootFile(SSHD_DROPIN, previous ?? '');
	const test = await sshd(['-t'], { okCodes: [0, 255] });
	if (test.code !== 0) {
		await restore();
		throw new AgentError('bad_request', `sshd rejected the config: ${test.stderr.trim()}`);
	}
	const portChanged = next.port !== current.port;
	// keep the door open on the new port before sshd moves there
	if (portChanged && (await firewall.status()).active)
		await firewall.allow(next.port, 'ssh (atc)').catch(() => undefined);
	try {
		await restartSsh(portChanged);
	} catch (e) {
		// nobody may be locked out: back to the settings that worked
		await restore();
		await restartSsh(portChanged).catch(() => undefined);
		throw e;
	}
	log.warn(next, 'sshd settings changed');
	return { ...(await sshdConfig()), sudoUsersWithKeys: withKeys, rootHasKey: rootKey };
});

defineOp('ssh.keys.list', async ({ user }) => ({ keys: await listKeys(user) }));

defineOp('ssh.keys.add', async ({ user, key }) => {
	const line = key.trim().split('\n')[0]!.trim();
	const r = await exec('ssh-keygen', ['-lf', '/dev/stdin'], {
		input: line + '\n',
		okCodes: [0, 255]
	});
	const parsed = r.code === 0 ? parseKeygenLine(r.stdout) : null;
	if (!parsed) throw new AgentError('bad_request', 'not a valid public key');
	const { path, uid, gid, home } = await authorizedKeysPath(user);
	const existing = await readFile(path, 'utf8').catch(() => '');
	if ((await listKeys(user)).some((k) => k.fingerprint === parsed.fingerprint))
		throw new AgentError('conflict', 'key already present');
	await mkdir(`${home}/.ssh`, { recursive: true, mode: 0o700 });
	await chown(`${home}/.ssh`, uid, gid);
	await chmod(`${home}/.ssh`, 0o700);
	await writeFile(
		path,
		(existing.endsWith('\n') || existing === '' ? existing : existing + '\n') + line + '\n',
		{ mode: 0o600 }
	);
	await chown(path, uid, gid);
	await chmod(path, 0o600);
	return { ok: true as const, key: parsed };
});

defineOp('ssh.keys.remove', async ({ user, fingerprint }) => {
	const { path, uid, gid } = await authorizedKeysPath(user);
	const text = await readFile(path, 'utf8').catch(() => '');
	const kept: string[] = [];
	let removed = false;
	for (const line of text.split('\n')) {
		if (!line.trim() || line.startsWith('#')) {
			kept.push(line);
			continue;
		}
		const r = await exec('ssh-keygen', ['-lf', '/dev/stdin'], {
			input: line + '\n',
			okCodes: [0, 255]
		}).catch(() => null);
		const parsed = r && r.code === 0 ? parseKeygenLine(r.stdout) : null;
		if (parsed?.fingerprint === fingerprint) removed = true;
		else kept.push(line);
	}
	if (!removed) throw new AgentError('not_found', 'key not found');
	await writeFile(path, kept.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });
	await chown(path, uid, gid);
	return { ok: true as const };
});

// ---- fail2ban ----------------------------------------------------------------------------------
/** Right after a (re)start fail2ban-client fails until the server socket is up; wait for it. */
async function waitForFail2ban(maxMs = 15_000): Promise<void> {
	const until = Date.now() + maxMs;
	for (;;) {
		const r = await exec('fail2ban-client', ['ping'], { timeoutMs: 5_000, okCodes: [0, 255] });
		if (r.code === 0) return;
		if (Date.now() > until) return;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

defineOp('fail2ban.status', async () => {
	const installed = await hasProgram('fail2ban-client');
	const config = parseJailLocal(await readFile(JAIL_FILE, 'utf8').catch(() => ''));
	if (!installed) return { installed: false, active: false, config, jails: [] };
	const active =
		(await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3] })).stdout.trim() ===
		'active';
	if (!active) return { installed: true, active: false, config, jails: [] };
	await waitForFail2ban();
	const jails = parseJailList(
		(await exec('fail2ban-client', ['status'], { timeoutMs: 15_000 })).stdout
	);
	const out = await Promise.all(
		jails.map(async (j) =>
			parseJailStatus(
				j,
				(await exec('fail2ban-client', ['status', j], { timeoutMs: 15_000 })).stdout
			)
		)
	);
	return { installed: true, active: true, config, jails: out };
});

defineOp('fail2ban.install', async (_p, ctx) => {
	const step = jobStep(ctx);
	const { packages, fail2banPackages } = platform();
	await packages.refresh(step);
	await packages.install(fail2banPackages, step);
	const { ports } = await sshdConfig();
	if (!(await exists(JAIL_FILE))) {
		await mkdir('/etc/fail2ban/jail.d', { recursive: true });
		await writeRootFile(
			JAIL_FILE,
			jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h', ignoreip: [] }, ports)
		);
		ctx.emit('log', { line: `wrote ${JAIL_FILE}` });
	}
	await step('systemctl', ['enable', 'fail2ban'], { timeoutMs: 60_000 });
	// the package has just started it; stopped before it answers, it hangs until systemd kills it
	const up = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3, 4] });
	if (up.code === 0) await waitForFail2ban();
	await step('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 });
	await waitForFail2ban();
	ctx.emit('log', { line: 'fail2ban is answering' });
	return { ok: true as const };
});

defineOp('fail2ban.set', async ({ active }) => {
	if (!(await hasProgram('fail2ban-client')))
		throw new AgentError('not_found', 'fail2ban is not installed');
	if (active) {
		await exec('systemctl', ['enable', '--now', 'fail2ban'], { timeoutMs: 60_000 });
		await waitForFail2ban();
	} else {
		await exec('systemctl', ['disable', '--now', 'fail2ban'], { timeoutMs: 60_000 });
	}
	log.warn({ active }, 'fail2ban switched');
	const now = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3] });
	return { ok: true as const, active: now.stdout.trim() === 'active' };
});

defineOp('fail2ban.config.set', async (c) => {
	const { ports } = await sshdConfig();
	await mkdir('/etc/fail2ban/jail.d', { recursive: true });
	await writeRootFile(JAIL_FILE, jailLocal(c, ports));
	const test = await exec('fail2ban-client', ['-t'], { timeoutMs: 30_000, okCodes: [0, 255] });
	if (test.code !== 0)
		throw new AgentError('bad_request', `fail2ban rejected the config: ${test.stderr.trim()}`);
	await exec('fail2ban-client', ['reload'], { timeoutMs: 60_000 }).catch(() =>
		exec('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 })
	);
	await waitForFail2ban();
	// an address put on the list is let in now, not only from its next ban on
	for (const ip of c.ignoreip.filter((a) => !a.includes('/')))
		await exec('fail2ban-client', ['unban', ip], { timeoutMs: 15_000, okCodes: [0, 255] });
	return { ok: true as const };
});

defineOp('fail2ban.ban', async ({ jail, ip, unban }) => {
	await exec('fail2ban-client', ['set', jail, unban ? 'unbanip' : 'banip', ip], {
		timeoutMs: 15_000
	});
	return { ok: true as const };
});
