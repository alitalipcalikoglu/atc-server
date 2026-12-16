// Host access controls: ufw rules, sshd settings and authorized keys, fail2ban. Everything goes
// through execFile with argv arrays; the lockout guards (ssh allow before `ufw enable`, no password
// login off without a sudo user that has a key) live here, not in the UI. Research:
// docs/research/security-misc.md.
import { access, mkdir, readFile, writeFile, chmod, chown, rename, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { defineOp, type OpContext } from './registry.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { parsePasswd } from './users.ts';
import { invalidateIds } from './fs.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type {
	FirewallRule,
	OpParams,
	OpResult,
	SshConfig
} from '../../../src/lib/shared/agent/ops.ts';

export const SSHD_DROPIN = '/etc/ssh/sshd_config.d/10-atc.conf';
export const JAIL_FILE = '/etc/fail2ban/jail.d/atc.local';

const exists = (p: string) =>
	access(p, constants.F_OK).then(
		() => true,
		() => false
	);
const bin = async (name: string) =>
	(await exists(`/usr/sbin/${name}`)) || (await exists(`/usr/bin/${name}`));

// ---- pure parsers (unit-tested) ------------------------------------------------------------------
/** `ufw status numbered` lines: `[ 1] 22/tcp   ALLOW IN   Anywhere   # ssh`. */
export function parseUfwNumbered(text: string): FirewallRule[] {
	const rules: FirewallRule[] = [];
	for (const raw of text.split('\n')) {
		const m =
			/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)\s+(IN|OUT|FWD)?\s*(.+?)\s*$/.exec(raw);
		if (!m) continue;
		let from = m[5]!;
		let comment: string | null = null;
		const c = from.indexOf('#');
		if (c >= 0) {
			comment = from.slice(c + 1).trim();
			from = from.slice(0, c).trim();
		}
		const to = m[2]!.trim();
		const v6 = / \(v6\)$/.test(to) || / \(v6\)$/.test(from);
		rules.push({
			num: Number(m[1]),
			to: to.replace(/ \(v6\)$/, ''),
			action: m[3]!,
			direction: m[4] ?? 'IN',
			from: from.replace(/ \(v6\)$/, ''),
			v6,
			comment
		});
	}
	return rules;
}

/** `ufw status verbose` header lines. */
export function parseUfwVerbose(text: string): {
	active: boolean;
	defaultIncoming: string | null;
	defaultOutgoing: string | null;
} {
	const active = /^Status:\s+active/m.test(text);
	const d = /^Default:\s+(\w+)\s+\(incoming\),\s+(\w+)\s+\(outgoing\)/m.exec(text);
	return { active, defaultIncoming: d?.[1] ?? null, defaultOutgoing: d?.[2] ?? null };
}

/** `sshd -T` output: lowercase `key value` lines. */
/** sshd -T prints the legacy spelling `without-password`; the panel only knows `prohibit-password`. */
function normalizeRootLogin(value: string | undefined): string {
	if (!value || value === 'without-password') return 'prohibit-password';
	return value;
}

export function parseSshdT(text: string): Omit<SshConfig, 'sudoUsersWithKeys'> {
	const map = new Map<string, string>();
	for (const line of text.split('\n')) {
		const i = line.indexOf(' ');
		if (i > 0) map.set(line.slice(0, i), line.slice(i + 1).trim());
	}
	return {
		port: Number(map.get('port') ?? 22),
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

export function jailLocal(c: OpParams<'fail2ban.config.set'>, sshPort: number): string {
	return [
		'# Written by ATC Server; edit through the panel.',
		'[sshd]',
		'enabled  = true',
		'backend  = systemd',
		`port     = ${sshPort}`,
		`maxretry = ${c.maxretry}`,
		`findtime = ${c.findtime}`,
		`bantime  = ${c.bantime}`,
		''
	].join('\n');
}

export function parseJailLocal(text: string): OpParams<'fail2ban.config.set'> | null {
	const get = (k: string) => new RegExp(`^${k}\\s*=\\s*(\\S+)`, 'm').exec(text)?.[1];
	const maxretry = get('maxretry');
	const findtime = get('findtime');
	const bantime = get('bantime');
	if (!maxretry || !findtime || !bantime) return null;
	return { maxretry: Number(maxretry), findtime, bantime };
}

// ---- helpers ---------------------------------------------------------------------------------------
async function sshdConfig(): Promise<Omit<SshConfig, 'sudoUsersWithKeys'>> {
	return parseSshdT((await exec('sshd', ['-T'], { timeoutMs: 15_000 })).stdout);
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

async function writeRootFile(path: string, content: string, mode = 0o644): Promise<void> {
	const tmp = `${path}.tmp`;
	await writeFile(tmp, content, { mode });
	await chmod(tmp, mode);
	await rename(tmp, path);
}

function streamExec(
	cmd: string,
	args: string[],
	ctx: OpContext,
	timeoutMs: number
): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
			env: {
				PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
				DEBIAN_FRONTEND: 'noninteractive',
				LC_ALL: 'C.UTF-8',
				HOME: '/root'
			},
			stdio: ['ignore', 'pipe', 'pipe'],
			detached: true
		});
		ctx.emit('log', { line: `$ ${cmd} ${args.join(' ')}` });
		const kill = () => {
			if (child.pid) {
				try {
					process.kill(-child.pid, 'SIGTERM');
				} catch {
					/* gone */
				}
			}
		};
		const timer = setTimeout(kill, timeoutMs);
		ctx.signal.addEventListener('abort', kill, { once: true });
		for (const s of [child.stdout, child.stderr]) {
			let buf = '';
			s.setEncoding('utf8');
			s.on('data', (c: string) => {
				buf += c;
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					ctx.emit('log', { line: buf.slice(0, nl).replace(/\r$/, '') });
					buf = buf.slice(nl + 1);
				}
			});
		}
		child.on('error', (e) => {
			clearTimeout(timer);
			reject(new AgentError('exec_failed', `${cmd}: ${e.message}`));
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve(code ?? 1);
		});
	});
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
	if (sudo) await exec('usermod', ['-aG', 'sudo', '--', name], { timeoutMs: 15_000 });
	else await exec('gpasswd', ['-d', name, 'sudo'], { timeoutMs: 15_000, okCodes: [0, 3] });
	invalidateIds();
	return { ok: true as const };
});

// ---- firewall ----------------------------------------------------------------------------------
async function ufwStatus(): Promise<OpResult<'firewall.status'>> {
	const installed = await bin('ufw');
	const sshPort = (await sshdConfig().catch(() => ({ port: 22 }))).port;
	if (!installed)
		return {
			installed: false,
			active: false,
			defaultIncoming: null,
			defaultOutgoing: null,
			rules: [],
			sshPort
		};
	const verbose = parseUfwVerbose(
		(await exec('ufw', ['status', 'verbose'], { timeoutMs: 15_000 })).stdout
	);
	const rules = verbose.active
		? parseUfwNumbered((await exec('ufw', ['status', 'numbered'], { timeoutMs: 15_000 })).stdout)
		: [];
	return { installed: true, ...verbose, rules, sshPort };
}

defineOp('firewall.status', ufwStatus);

/** The allow rules added before `ufw enable`: SSH and the web ports Caddy serves the panel and the
 * sites on. Without 80/443 the first enable locked the browser out while SSH stayed open. A port an
 * existing ALLOW IN rule already covers (`80/tcp` and `443/tcp` added by hand, or an older
 * `80,443/tcp`) is skipped, so toggling the firewall never leaves duplicate rules behind. */
export function enableAllowRules(
	sshPort: number,
	existing: readonly FirewallRule[] = []
): string[][] {
	const covered = (port: number) =>
		existing.some((r) => r.action === 'ALLOW' && r.direction === 'IN' && ruleCovers(r.to, port));
	const rules: string[][] = [];
	if (!covered(sshPort)) rules.push(['allow', `${sshPort}/tcp`, 'comment', 'ssh (atc)']);
	const web = [80, 443].filter((p) => !covered(p));
	if (web.length === 2) rules.push(['allow', '80,443/tcp', 'comment', 'web (atc)']);
	else for (const p of web) rules.push(['allow', `${p}/tcp`, 'comment', 'web (atc)']);
	return rules;
}

/** Whether a ufw "To" spec (`80/tcp`, `80,443/tcp`, `8000:8100/tcp`, `Anywhere`) includes a port. */
export function ruleCovers(to: string, port: number): boolean {
	const spec = to.split('/')[0]!.split(' ')[0]!;
	if (spec === 'Anywhere') return true;
	return spec.split(',').some((part) => {
		const [a, b] = part.split(':').map(Number);
		return b === undefined ? a === port : a! <= port && port <= b;
	});
}

defineOp('firewall.set', async ({ active }) => {
	if (!(await bin('ufw'))) throw new AgentError('not_found', 'ufw is not installed');
	if (active) {
		const port = (await sshdConfig()).port;
		const existing = parseUfwNumbered(
			(await exec('ufw', ['status', 'numbered'], { timeoutMs: 15_000 })).stdout
		);
		for (const args of enableAllowRules(port, existing))
			await exec('ufw', args, { timeoutMs: 30_000 });
		await exec('ufw', ['default', 'deny', 'incoming'], { timeoutMs: 30_000 });
		await exec('ufw', ['default', 'allow', 'outgoing'], { timeoutMs: 30_000 });
		await exec('ufw', ['--force', 'enable'], { timeoutMs: 60_000 });
		log.warn({ port }, 'ufw enabled');
	} else {
		await exec('ufw', ['disable'], { timeoutMs: 60_000 });
		log.warn('ufw disabled');
	}
	return { ok: true as const, active: (await ufwStatus()).active };
});

defineOp('firewall.rule.add', async ({ action, port, proto, from, comment }) => {
	const args: string[] = [action];
	if (from) args.push('from', from, 'to', 'any', 'port', port);
	else args.push(port);
	if (proto !== 'any') args.push('proto', proto);
	else if (port.includes(',') || port.includes(':'))
		throw new AgentError('bad_request', 'multiport rules need a protocol');
	if (comment) args.push('comment', comment);
	await exec('ufw', args, { timeoutMs: 30_000 });
	return { ok: true as const };
});

defineOp('firewall.rule.delete', async ({ num }) => {
	// Re-read right before deleting: numbers shift after every change.
	const rules = parseUfwNumbered(
		(await exec('ufw', ['status', 'numbered'], { timeoutMs: 15_000 })).stdout
	);
	const rule = rules.find((r) => r.num === num);
	if (!rule) throw new AgentError('not_found', `rule ${num} not found`);
	await exec('ufw', ['--force', 'delete', String(num)], { timeoutMs: 30_000 });
	return { ok: true as const };
});

// ---- ssh ---------------------------------------------------------------------------------------
defineOp('ssh.config', async () => ({
	...(await sshdConfig()),
	sudoUsersWithKeys: await sudoUsersWithKeys()
}));

defineOp('ssh.config.set', async (p) => {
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
	await mkdir('/etc/ssh/sshd_config.d', { recursive: true });
	const previous = await readFile(SSHD_DROPIN, 'utf8').catch(() => null);
	await writeRootFile(SSHD_DROPIN, sshdDropin(next));
	const test = await exec('sshd', ['-t'], { timeoutMs: 15_000, okCodes: [0, 255] });
	if (test.code !== 0) {
		if (previous === null) await writeRootFile(SSHD_DROPIN, '');
		else await writeRootFile(SSHD_DROPIN, previous);
		throw new AgentError('bad_request', `sshd rejected the config: ${test.stderr.trim()}`);
	}
	if (next.port !== current.port) {
		// Keep the door open on the new port before reloading when ufw is active.
		const fw = await ufwStatus();
		if (fw.active)
			await exec('ufw', ['allow', `${next.port}/tcp`, 'comment', 'ssh (atc)'], {
				timeoutMs: 30_000
			}).catch(() => undefined);
		// Ubuntu 22.10+ socket activation: the unit listens on the configured port only after a daemon-reload.
		await exec('systemctl', ['daemon-reload'], { timeoutMs: 30_000 }).catch(() => undefined);
		await exec('systemctl', ['restart', 'ssh.socket'], {
			timeoutMs: 30_000,
			okCodes: [0, 1, 5]
		}).catch(() => undefined);
	}
	await exec('systemctl', ['reload-or-restart', 'ssh.service'], { timeoutMs: 30_000 });
	log.warn(next, 'sshd settings changed');
	return { ...(await sshdConfig()), sudoUsersWithKeys: withKeys };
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
	const installed = await bin('fail2ban-client');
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
	const step = async (cmd: string, args: string[], timeoutMs = 900_000) => {
		const code = await streamExec(cmd, args, ctx, timeoutMs);
		if (code !== 0) throw new AgentError('exec_failed', `${cmd} exited with ${code}`, { code });
	};
	await step('apt-get', ['update', '-qq']);
	await step('apt-get', ['install', '-y', '-qq', 'fail2ban', 'python3-systemd']);
	const port = (await sshdConfig()).port;
	if (!(await exists(JAIL_FILE))) {
		await mkdir('/etc/fail2ban/jail.d', { recursive: true });
		await writeRootFile(
			JAIL_FILE,
			jailLocal({ maxretry: 5, findtime: '10m', bantime: '1h' }, port)
		);
		ctx.emit('log', { line: `wrote ${JAIL_FILE}` });
	}
	await step('systemctl', ['enable', '--now', 'fail2ban'], 60_000);
	await step('systemctl', ['restart', 'fail2ban'], 60_000);
	await waitForFail2ban();
	ctx.emit('log', { line: 'fail2ban is answering' });
	return { ok: true as const };
});

defineOp('fail2ban.config.set', async (c) => {
	const port = (await sshdConfig()).port;
	await mkdir('/etc/fail2ban/jail.d', { recursive: true });
	await writeRootFile(JAIL_FILE, jailLocal(c, port));
	const test = await exec('fail2ban-client', ['-t'], { timeoutMs: 30_000, okCodes: [0, 255] });
	if (test.code !== 0)
		throw new AgentError('bad_request', `fail2ban rejected the config: ${test.stderr.trim()}`);
	await exec('fail2ban-client', ['reload'], { timeoutMs: 60_000 }).catch(() =>
		exec('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 })
	);
	await waitForFail2ban();
	return { ok: true as const };
});

defineOp('fail2ban.ban', async ({ jail, ip, unban }) => {
	await exec('fail2ban-client', ['set', jail, unban ? 'unbanip' : 'banip', ip], {
		timeoutMs: 15_000
	});
	return { ok: true as const };
});

void stat;
