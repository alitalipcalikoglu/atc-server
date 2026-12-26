// Host access controls: the firewall, sshd settings and authorized keys, fail2ban. Everything goes
// through execFile with argv arrays; the lockout guards (SSH allowed before the firewall starts, no
// password login off without a sudo user that has a key) live in the agent, not in the UI. Research:
// docs/research/security-misc.md.
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { cleanup } from '../cancel.ts';
import { undoAll } from '../undone.ts';
import { writeDurable } from '../os/system-file.ts';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { exists, hasProgram } from '../os/files.ts';
import { readOwnFile, rewriteOwnFile } from '../os/own-file.ts';
import { platform } from '../os/index.ts';
import { openSshPort, restartSsh, restartSshOrGoBack, sshd } from '../os/sshd.ts';
import { ackUndone, arm, keep, onUndo, undo, undoState } from '../undo.ts';
import { ruleLetsIn, ruleRefuses, sshTightens } from '../../../src/lib/shared/undo.ts';
import { forgetStarts } from '../os/units.ts';
import { VPN_TAG } from './vpn.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { parsePasswd } from '../passwd.ts';
import { invalidateIds } from './fs.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { locksOut, type SshAdmin, type SshChange } from '../../../src/lib/shared/ssh-access.ts';
import { PASSWORD_TEXT } from '../../../src/lib/shared/agent/ops/schemas.ts';
import type { OpParams, OpResult, SshConfig, SshKey } from '../../../src/lib/shared/agent/ops.ts';

export const SSHD_DROPIN = '/etc/ssh/sshd_config.d/10-atc.conf';
export const JAIL_FILE = '/etc/fail2ban/jail.d/atc.local';

// ---- pure parsers (unit-tested) ------------------------------------------------------------------
/** What sshd itself says; the rest of `SshConfig` is about the server's users. */
type SshdSettings = Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey' | 'admins'>;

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
export function parseSshdT(text: string): SshdSettings {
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

/** The settings of a fragment as sshd writes their names, for the ones the panel sets. */
const SET_HERE = ['port', 'permitrootlogin', 'passwordauthentication'] as const;

/**
 * Which wanted settings sshd does not use although the panel's fragment says so: for most of them the
 * first file that names one wins, and another file may be read before ours.
 */
export function ignoredSettings(
	want: { port: number; permitRootLogin: string; passwordAuthentication: boolean },
	got: SshdSettings
): (typeof SET_HERE)[number][] {
	return SET_HERE.filter((k) =>
		k === 'port'
			? !got.ports.includes(want.port)
			: k === 'permitrootlogin'
				? got.permitRootLogin !== want.permitRootLogin
				: got.passwordAuthentication !== want.passwordAuthentication
	);
}

/** The line of a sshd config file that names `key`, outside `Match` blocks; null when none does. */
export function settingLine(text: string, key: string): string | null {
	for (const line of text.split('\n')) {
		const name = /^\s*(\w+)/.exec(line)?.[1]?.toLowerCase();
		if (name === 'match') return null;
		if (name === key) return line.trim();
	}
	return null;
}

/**
 * Whether the password field of /etc/shadow takes a password: `!`, `*` and `!$6$…` are locked, an
 * empty one is refused by sshd.
 */
export function passwordUsable(shadow: string, user: string): boolean {
	const field = shadow
		.split('\n')
		.find((l) => l.startsWith(`${user}:`))
		?.split(':')[1];
	return !!field && /^[$_]|^[./0-9A-Za-z]{13}$/.test(field);
}

/** The groups whose members sudo lets run anything, as the distributions ship it. */
export const ADMIN_GROUPS: readonly string[] = ['sudo', 'admin', 'wheel'];

/** Members of the administrators' groups: the ones listed and the ones whose main group it is. */
export function adminNames(group: string, passwd: string): string[] {
	const names = new Set<string>(['root']);
	const gids = new Set<number>();
	for (const line of group.split('\n')) {
		const [g, , gid, members] = line.split(':');
		if (!ADMIN_GROUPS.includes(g ?? '')) continue;
		gids.add(Number(gid));
		for (const m of (members ?? '').split(',')) if (m) names.add(m);
	}
	const users = parsePasswd(passwd);
	for (const u of users) if (gids.has(u.gid)) names.add(u.name);
	// an account without a shell signs in but gets nowhere
	return [...names].filter((n) => {
		const u = users.find((x) => x.name === n);
		return u && !/(nologin|false)$/.test(u.shell);
	});
}

/** `ssh-keygen -lf` line: `256 SHA256:xxxx comment (ED25519)`. */
export function parseKeygenLine(line: string): SshKey | null {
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
async function sshdConfig(): Promise<SshdSettings> {
	return parseSshdT((await sshd(['-T'])).stdout);
}

async function authorizedKeysPath(
	user: string
): Promise<{ path: string; uid: number; gid: number; home: string }> {
	const u = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((x) => x.name === user);
	if (!u) throw new AgentError('not_found', `user ${user} not found`);
	return { path: `${u.home}/.ssh/authorized_keys`, uid: u.uid, gid: u.gid, home: u.home };
}

/**
 * One line of `authorized_keys`, null when it is no key. Read as `-`, not `/dev/stdin`: Node hands a
 * child a socket, which cannot be opened again by its path.
 */
export async function readKey(line: string): Promise<SshKey | null> {
	const r = await exec('ssh-keygen', ['-lf', '-'], { input: line + '\n', okCodes: [0, 255] });
	return r.code === 0 ? parseKeygenLine(r.stdout) : null;
}

async function listKeys(user: string, lines = false): Promise<OpResult<'ssh.keys.list'>['keys']> {
	const { path, uid } = await authorizedKeysPath(user);
	return keysIn(await readOwnFile(path, uid), lines);
}

async function keysIn(text: string, lines = false): Promise<OpResult<'ssh.keys.list'>['keys']> {
	const keys: OpResult<'ssh.keys.list'>['keys'] = [];
	for (const line of text.split('\n')) {
		if (!line.trim() || line.startsWith('#')) continue;
		const parsed = await readKey(line).catch(() => null);
		if (parsed) keys.push(lines ? { ...parsed, line: line.trim() } : parsed);
	}
	return keys;
}

/** root and every administrator with a login shell, with what each could sign in with. */
async function sshAdmins(): Promise<SshAdmin[]> {
	const [group, passwd, shadow] = await Promise.all([
		readFile('/etc/group', 'utf8'),
		readFile('/etc/passwd', 'utf8'),
		readFile('/etc/shadow', 'utf8').catch(() => '')
	]);
	return Promise.all(
		adminNames(group, passwd).map(async (name) => ({
			name,
			key: (await listKeys(name).catch(() => [])).length > 0,
			password: passwordUsable(shadow, name)
		}))
	);
}

async function fullSshConfig(): Promise<OpResult<'ssh.config'>> {
	const [settings, admins, trial] = await Promise.all([
		sshdConfig(),
		sshAdmins(),
		undoState('ssh')
	]);
	return {
		...settings,
		sudoUsersWithKeys: admins.filter((u) => u.key).map((u) => u.name),
		rootHasKey: admins.some((u) => u.name === 'root' && u.key),
		admins,
		...trial
	};
}

/**
 * The SSH settings from before a change on trial: the panel's file, the port they had, and whether
 * that port was one only the VPN reaches.
 */
type SshBefore = { dropin: string | null; port: number; vpnOnly: boolean };
/** Whether the VPN's rules close `port` to everybody else. */
const vpnCloses = (rules: readonly { port: number; action: string }[] | null, port: number) =>
	rules?.some((r) => r.port === port && r.action === 'deny') ?? false;
async function sshBefore(dropin: string | null, port: number): Promise<SshBefore> {
	const guard = await platform()
		.firewall.tagged(VPN_TAG)
		.catch(() => null);
	return { dropin, port, vpnOnly: vpnCloses(guard, port) };
}
onUndo('ssh', async ({ dropin, port, vpnOnly }: SshBefore) => {
	const now = await sshdConfig().catch(() => null);
	const moved = now?.port !== port;
	await mkdir('/etc/ssh/sshd_config.d', { recursive: true });
	if (dropin === null) await rm(SSHD_DROPIN, { force: true });
	else await writeRootFile(SSHD_DROPIN, dropin);
	const { firewall } = platform();
	// the way back in must be open: the rule of the earlier port may have been removed since
	if (moved && (await firewall.status().catch(() => null))?.active)
		await firewall.allow(port, 'ssh (atc)').catch((err: unknown) => {
			log.error({ err, port }, 'the earlier SSH port could not be let through the firewall');
		});
	// SSH that only the VPN reached is not open to everybody for coming back: the guard the panel
	// moved along with the port comes back with it (the panel sets all of it again when it hears)
	if (moved && vpnOnly && now) {
		const guard = await firewall.tagged(VPN_TAG).catch(() => null);
		if (guard && !vpnCloses(guard, port) && vpnCloses(guard, now.port))
			await firewall
				.setTagged(
					VPN_TAG,
					guard.map((r) => (r.port === now.port ? { ...r, port } : r))
				)
				.catch((err: unknown) => {
					log.error({ err, port }, 'the VPN guard did not follow SSH back to its port');
				});
	}
	await restartSsh(moved);
	await syncJailPorts().catch(jailNotSynced);
});

/**
 * Refuses a change after which no administrator could sign in over SSH any more. A server without
 * sshd has its users managed too. One that has it and does not say its settings is another matter:
 * every read failure used to count as "no sshd" and the check was passed over in silence, at the
 * removal of an account, of sudo rights and of the last key (audit 2026-12-23).
 */
export async function keepSomebodyIn(
	change: SshChange,
	os: {
		config: () => Promise<Parameters<typeof locksOut>[0]>;
		hasSshd: () => Promise<boolean>;
	} = { config: fullSshConfig, hasSshd: () => hasProgram('sshd') }
): Promise<void> {
	const now = await os.config().catch(async (err: unknown) => {
		if (!(await os.hasSshd())) return null;
		throw new AgentError(
			'exec_failed',
			`the SSH settings could not be read, so the change was not made: ${errMessage(err)}`,
			{ reason: 'ssh_unread', command: 'sshd -T' }
		);
	});
	if (now && locksOut(now, change))
		throw new AgentError('forbidden', 'nobody could sign in over SSH any more', {
			reason: 'ssh_lockout'
		});
}

/**
 * Puts a settings file of the system in place to be tried, and gives the way back to what was there
 * before (no file, when there was none). Whoever tries it calls that when the service refuses the
 * file or does not come up with it: the service runs on with the old settings then, and a file on
 * disk that says otherwise would be what its next start reads.
 */
async function writeOnTrial(
	path: string,
	content: string
): Promise<{ previous: string | null; restore: () => Promise<void> }> {
	const previous = await readFile(path, 'utf8').catch(() => null);
	await writeRootFile(path, content);
	return {
		previous,
		restore: () => (previous === null ? rm(path, { force: true }) : writeRootFile(path, previous))
	};
}

/**
 * The checks of a settings file on trial. Whatever ends them (a refusal, their time limit, a
 * cancelled operation), the file of before comes back: left on disk, settings nobody had tried
 * would have been the ones of the next start. Under `cleanup`: a cancelled operation starts no
 * command and no write any more.
 */
async function orTakenBack<T>(
	path: string,
	restore: () => Promise<void>,
	checks: () => Promise<T>
): Promise<T> {
	try {
		return await checks();
	} catch (e) {
		throw await cleanup(() => undoAll(e, [{ what: path, run: restore }]));
	}
}

async function writeRootFile(path: string, content: string, mode = 0o644): Promise<void> {
	await writeDurable(path, content, { mode });
}

// ---- users (extra) -----------------------------------------------------------------------------
defineOp('users.setPassword', async ({ name, password }) => {
	if (name === 'root') throw new AgentError('forbidden', 'root password is not managed here');
	// `chpasswd` reads one `name:password` record a line: a line end in the password would be a
	// second record, another account's (root's too). The schema refuses it; so does this
	if (!PASSWORD_TEXT.test(password))
		throw new AgentError('bad_request', 'a password cannot hold a line end');
	await exec('chpasswd', [], { input: `${name}:${password}\n`, timeoutMs: 15_000 });
	return { ok: true as const };
});

/** Every group of an account, its main group too, as the account database has them now. */
async function groupsOf(name: string): Promise<string[]> {
	const r = await exec('id', ['-Gn', '--', name], { timeoutMs: 10_000 }).catch(() => {
		throw new AgentError('not_found', `user ${name} not found`);
	});
	return r.stdout.trim().split(/\s+/).filter(Boolean);
}

/**
 * What sudo itself lets an account run: the entries of `sudo -l -U`, whichever group or file gives
 * them (cloud images ship a rule of their own for the first user). Empty when it lets nothing, and
 * when sudo is not there to ask.
 */
export const sudoEntries = (listing: string): string[] =>
	listing
		.split('\n')
		.filter((l) => /^\s+\(/.test(l))
		.map((l) => l.trim());

defineOp('users.groups', async ({ name }) => {
	const groups = await groupsOf(name);
	return { groups, sudo: groups.some((g) => ADMIN_GROUPS.includes(g)) };
});

defineOp('users.setSudo', async ({ name, sudo }) => {
	if (name === 'root') throw new AgentError('forbidden', 'root is always privileged');
	if (sudo) {
		await exec('usermod', ['-aG', platform().adminGroup, '--', name], { timeoutMs: 15_000 });
		invalidateIds();
		return { ok: true as const };
	}
	await keepSomebodyIn({ removeAdmin: name });
	// out of every group that gives the right, not only the one this system adds people to
	for (const group of (await groupsOf(name)).filter((g) => ADMIN_GROUPS.includes(g)))
		await exec('gpasswd', ['-d', name, group], { timeoutMs: 15_000, okCodes: [0, 3] });
	invalidateIds();
	// audit 2026-12-23: "removed" was said while the account kept the right another way
	const groups = (await groupsOf(name)).filter((g) => ADMIN_GROUPS.includes(g));
	if (groups.length)
		throw new AgentError(
			'conflict',
			`${name} still runs commands as root: ${groups.join(', ')} is its main group`,
			{ reason: 'still_admin', by: groups.join(', ') }
		);
	const listing = await exec('sudo', ['-n', '-l', '-U', name], { timeoutMs: 15_000 }).then(
		(r) => r.stdout,
		() => ''
	);
	const [entry] = sudoEntries(listing);
	if (entry)
		throw new AgentError(
			'conflict',
			`${name} still runs commands as root: a sudoers rule of its own lets it (${entry})`,
			{ reason: 'still_admin', by: 'sudoers' }
		);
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
	return {
		tool: firewall.name,
		...(await firewall.status()),
		sshPorts,
		...(await undoState('firewall'))
	};
}

/**
 * Runs a change to the firewall that can shut somebody out on trial (undo.ts): the firewall as it
 * is now is what comes back unless the change is kept. One that is off refuses nobody, whatever
 * its rules say; turning it on is a change on trial of its own.
 */
async function onTrial<T>(risky: boolean, change: () => Promise<T>): Promise<T> {
	const { firewall } = platform();
	if (!risky) return change();
	const armed = await arm('firewall', await firewall.snapshot());
	try {
		return await change();
	} catch (e) {
		await armed.cancel();
		throw e;
	}
}
onUndo('firewall', (snapshot) => platform().firewall.restore(snapshot));

defineOp('firewall.status', firewallStatus);

defineOp('firewall.set', async ({ active }) => {
	const { firewall } = platform();
	if (!(await firewall.status()).installed)
		throw new AgentError('not_found', `${firewall.name} is not installed`);
	if (active) {
		const { ports } = await sshdConfig();
		// one that is on already changes nothing by being turned on
		const wasOn = (await firewall.status()).active;
		await onTrial(!wasOn, () => firewall.enable(ports));
		log.warn({ ports }, 'firewall enabled');
	} else {
		await firewall.disable();
		log.warn('firewall disabled');
	}
	return { ok: true as const, active: (await firewall.status()).active };
});

defineOp('firewall.rule.add', async (rule) => {
	const { firewall } = platform();
	const on = (await firewall.status()).active;
	await onTrial(on && ruleRefuses(rule.action), () => firewall.add(rule));
	return { ok: true as const };
});

defineOp('firewall.rule.delete', async ({ num }) => {
	const { firewall } = platform();
	// listed only while it is on
	const rule = (await firewall.status()).rules.find((r) => r.num === num);
	await onTrial(rule !== undefined && ruleLetsIn(rule.action), () => firewall.remove(num));
	return { ok: true as const };
});

defineOp('undo.keep', async ({ area }) => ({ ok: true as const, kept: await keep(area) }));
defineOp('undo.now', async ({ area }) => ({
	ok: true as const,
	undone: (await undo(area, false)) !== 'none'
}));
defineOp('undo.ack', async ({ area }) => {
	await ackUndone(area);
	return { ok: true as const };
});

// ---- ssh ---------------------------------------------------------------------------------------
defineOp('ssh.config', fullSshConfig);

/** The other file that names a setting first, for the message: `50-cloud-init.conf: PasswordAuthentication yes`. */
async function whoSets(key: string): Promise<string> {
	const dir = '/etc/ssh/sshd_config.d';
	const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.conf')).sort();
	for (const path of [...files.map((f) => `${dir}/${f}`), '/etc/ssh/sshd_config']) {
		if (path === SSHD_DROPIN) continue;
		const line = settingLine(await readFile(path, 'utf8').catch(() => ''), key);
		if (line) return `${path}: ${line}`;
	}
	return key;
}

defineOp('ssh.config.set', async (p) => {
	const before = await fullSshConfig();
	const current = before;
	const next = {
		port: p.port ?? current.port,
		permitRootLogin: p.permitRootLogin ?? current.permitRootLogin,
		passwordAuthentication: p.passwordAuthentication ?? current.passwordAuthentication
	};
	if (!next.passwordAuthentication && before.sudoUsersWithKeys.length === 0)
		throw new AgentError(
			'forbidden',
			'no sudo user has an authorized key; password login stays on',
			{ reason: 'no_keys' }
		);
	if (
		p.permitRootLogin === 'prohibit-password' &&
		current.permitRootLogin !== 'prohibit-password' &&
		!before.rootHasKey
	)
		throw new AgentError(
			'forbidden',
			'root has no authorized key; key-only root login would let nobody in as root',
			{ reason: 'no_root_key' }
		);
	if (locksOut(before, next))
		throw new AgentError('forbidden', 'nobody could sign in over SSH any more', {
			reason: 'ssh_lockout'
		});
	await mkdir('/etc/ssh/sshd_config.d', { recursive: true });
	const { previous, restore } = await writeOnTrial(SSHD_DROPIN, sshdDropin(next));
	const portChanged = next.port !== current.port;
	const trial = await orTakenBack(SSHD_DROPIN, restore, async () => {
		const test = await sshd(['-t'], { okCodes: [0, 255] });
		if (test.code !== 0)
			throw new AgentError('bad_request', `sshd rejected the config: ${test.stderr.trim()}`);
		// the test says the file is valid, not that its settings are the ones in force
		const inForce = await sshdConfig();
		const [ignored] = ignoredSettings(next, inForce);
		if (ignored) {
			// `Port` lines add up; only a ListenAddress with a port of its own leaves ours out
			const by = await whoSets(ignored === 'port' ? 'listenaddress' : ignored);
			throw new AgentError(
				'conflict',
				`sshd does not use the setting, another file sets it: ${by}`,
				{ reason: 'sshd_ignores', by }
			);
		}
		// on trial from before SSH moves: what the checks above cannot see (a firewall in front of
		// the server, a key that is not the administrator's) shows only once somebody tries to get in
		return sshTightens(current, next) ? arm('ssh', await sshBefore(previous, current.port)) : null;
	});
	let shut: (() => Promise<void>) | null = null;
	try {
		// keep the door open on the new port before sshd moves there; no door, no move
		if (portChanged) shut = await openSshPort(next.port, restore);
		// nobody may be locked out: when it does not start, or does not listen where it should,
		// back to the settings that worked
		await restartSshOrGoBack(portChanged, restore, portChanged ? next.port : undefined);
	} catch (e) {
		await trial?.cancel();
		// SSH is back on its port: the door opened for the new one is of no use to it, and stayed
		// open to everybody (audit 2026-12-23). Only the rule added here goes.
		throw shut
			? await undoAll(e, [
					{ what: `the firewall rule that opens port ${next.port} (remove it by hand)`, run: shut }
				])
			: e;
	}
	log.warn(next, 'sshd settings changed');
	// what did not follow the port is said to whoever moved it, not only to the log
	const warnings: string[] = [];
	if (portChanged)
		await syncJailPorts().catch((err: unknown) => {
			jailNotSynced(err);
			warnings.push(`fail2ban: ${errMessage(err)}`);
		});
	return { ...(await fullSshConfig()), warnings };
});

defineOp('ssh.keys.list', async ({ user, lines }) => ({ keys: await listKeys(user, lines) }));

defineOp('ssh.keys.add', async ({ user, key }) => {
	const line = key.trim().split('\n')[0]!.trim();
	const parsed = await readKey(line);
	if (!parsed) throw new AgentError('bad_request', 'not a valid public key');
	const { uid, gid, home } = await authorizedKeysPath(user);
	await rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', { uid, gid }, async (existing) => {
		if ((await keysIn(existing)).some((k) => k.fingerprint === parsed.fingerprint))
			throw new AgentError('conflict', 'key already present');
		return (existing.endsWith('\n') || existing === '' ? existing : existing + '\n') + line + '\n';
	});
	return { ok: true as const, key: parsed };
});

defineOp('ssh.keys.remove', async ({ user, fingerprint }) => {
	const { uid, gid, home } = await authorizedKeysPath(user);
	await rewriteOwnFile(`${home}/.ssh`, 'authorized_keys', { uid, gid }, async (text) => {
		const all = await keysIn(text);
		if (all.length === 1 && all[0]!.fingerprint === fingerprint)
			await keepSomebodyIn({ loseKey: user });
		const kept: string[] = [];
		let removed = false;
		for (const line of text.split('\n')) {
			if (!line.trim() || line.startsWith('#')) {
				kept.push(line);
				continue;
			}
			const parsed = await readKey(line).catch(() => null);
			if (parsed?.fingerprint === fingerprint) removed = true;
			else kept.push(line);
		}
		if (!removed) throw new AgentError('not_found', 'key not found');
		return kept.join('\n').replace(/\n*$/, '\n');
	});
	return { ok: true as const };
});

// ---- fail2ban ----------------------------------------------------------------------------------
/** Right after a (re)start fail2ban-client fails until the server socket is up; wait for it. */
async function waitForFail2ban(maxMs = 15_000): Promise<boolean> {
	const until = Date.now() + maxMs;
	for (;;) {
		const r = await exec('fail2ban-client', ['ping'], { timeoutMs: 5_000, okCodes: [0, 255] });
		if (r.code === 0) return true;
		if (Date.now() > until) return false;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

/**
 * fail2ban must answer after `what`, or `what` did not work: an install, a switch-on and a new
 * configuration used to say "done" over a service that never came up (audit 2026-12-23). The
 * last line of its journal goes with the error: it is where fail2ban says why.
 */
async function needFail2ban(what: string): Promise<void> {
	if (await waitForFail2ban()) return;
	const last = await exec('journalctl', ['-u', 'fail2ban', '-n', '1', '-o', 'cat', '--no-pager'], {
		timeoutMs: 10_000,
		okCodes: [0, 1]
	}).then(
		(r) => r.stdout.trim(),
		() => ''
	);
	throw new AgentError('exec_failed', notAnswering(what, last), { reason: 'fail2ban_silent' });
}
export const notAnswering = (what: string, lastLine: string): string =>
	`fail2ban does not answer after ${what}${lastLine ? `: ${lastLine.slice(0, 300)}` : ''}`;

/**
 * Keeps fail2ban's SSH jail on the ports sshd listens on: after the port moved it went on blocking
 * addresses on the old one only. Also at agent start, for a port changed before this existed or by
 * hand. Only the file the panel wrote is touched. True when it had to change.
 */
export async function syncJailPorts(
	os: {
		read: () => Promise<string>;
		write: (text: string) => Promise<void>;
		ports: () => Promise<number[]>;
		/** Loads the file into a fail2ban that runs; nothing to do for one that does not. */
		reload: () => Promise<void>;
	} = {
		read: () => readFile(JAIL_FILE, 'utf8').catch(() => ''),
		write: (text) => writeRootFile(JAIL_FILE, text),
		ports: async () => (await sshdConfig()).ports,
		reload: async () => {
			const up = await exec('systemctl', ['is-active', 'fail2ban'], { okCodes: [0, 3, 4] });
			if (up.code === 0) await reloadFail2ban();
		}
	}
): Promise<boolean> {
	const text = await os.read();
	const config = parseJailLocal(text);
	if (!config) return false;
	const next = jailLocal(config, await os.ports());
	if (next === text) return false;
	await os.write(next);
	try {
		await os.reload();
	} catch (e) {
		// The file is how the next look knows that something is owed: left as written, every later
		// one found it "already right" and the service kept the old port for good (audit 2026-12-23)
		await os
			.write(text)
			.catch((err: unknown) => log.error({ err }, 'fail2ban: the SSH jail file was not put back'));
		throw e;
	}
	log.info('fail2ban: the SSH jail follows the new port');
	return true;
}
export const jailNotSynced = (err: unknown): void =>
	log.error({ err }, 'fail2ban: the SSH jail still guards the old port');

async function reloadFail2ban(): Promise<void> {
	await exec('fail2ban-client', ['reload'], { timeoutMs: 60_000 }).catch(async () => {
		await forgetStarts('fail2ban');
		await exec('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 });
	});
	await needFail2ban('its settings were loaded again');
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
	await forgetStarts('fail2ban');
	await step('systemctl', ['restart', 'fail2ban'], { timeoutMs: 60_000 });
	await needFail2ban('the install');
	ctx.emit('log', { line: 'fail2ban is answering' });
	return { ok: true as const };
});

defineOp('fail2ban.set', async ({ active }) => {
	if (!(await hasProgram('fail2ban-client')))
		throw new AgentError('not_found', 'fail2ban is not installed');
	if (active) {
		await forgetStarts('fail2ban');
		await exec('systemctl', ['enable', '--now', 'fail2ban'], { timeoutMs: 60_000 });
		await needFail2ban('it was switched on');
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
	// audit 2026-12-23: a refused file stayed on disk while the service ran on with the old one, and
	// its next start would not have come up
	const { restore } = await writeOnTrial(JAIL_FILE, jailLocal(c, ports));
	await orTakenBack(JAIL_FILE, restore, async () => {
		const test = await exec('fail2ban-client', ['-t'], { timeoutMs: 30_000, okCodes: [0, 255] });
		if (test.code !== 0)
			throw new AgentError('bad_request', `fail2ban rejected the config: ${test.stderr.trim()}`);
	});
	try {
		await reloadFail2ban();
	} catch (e) {
		// it did not come up with the new file: back to the one it ran with, and up again
		await cleanup(async () => {
			await restore();
			await reloadFail2ban().catch((err: unknown) =>
				log.error({ err }, 'fail2ban: not running after its settings were put back')
			);
		});
		throw e;
	}
	// an address put on the list is let in now, not only from its next ban on
	// one that is still banned is named: its owner was told "saved" and stayed locked out
	const notUnbanned: string[] = [];
	for (const ip of c.ignoreip.filter((a) => !a.includes('/'))) {
		const r = await exec('fail2ban-client', ['unban', ip], {
			timeoutMs: 15_000,
			okCodes: [0, 255]
		}).catch(() => null);
		if (r?.code !== 0) notUnbanned.push(ip);
	}
	return { ok: true as const, notUnbanned };
});

defineOp('fail2ban.ban', async ({ jail, ip, unban }) => {
	await exec('fail2ban-client', ['set', jail, unban ? 'unbanip' : 'banip', ip], {
		timeoutMs: 15_000
	});
	return { ok: true as const };
});
