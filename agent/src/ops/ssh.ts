// SSH: the settings of the server and the keys of the accounts. The guards against locking everybody
// out (no password login off without an administrator that has a key) live here, not in the UI.
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import type { OpParams, OpResult, SshKey } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { locksOut, type SshChange } from '../../../src/lib/shared/ssh-access.ts';
import { sshTightens } from '../../../src/lib/shared/undo.ts';
import { cleanup } from '../cancel.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { readOwnFile, rewriteOwnFile } from '../os/own-file.ts';
import { openSshPort, SSH_RULE, restartSsh, restartSshOrGoBack, sshd } from '../os/sshd.ts';
import { accountNamed } from '../passwd.ts';
import { orTakenBack, writeOnTrial, writeRootFile } from '../root-file.ts';
import {
	ignoredSettings,
	parseKeygenLine,
	settingLine,
	SSHD_DROPIN,
	sshdConfig,
	sshdDropin
} from '../sshd-settings.ts';
import { arm, onUndo, undoState } from '../undo.ts';
import { undoAll } from '../undone.ts';
import { inAccountsTurn } from './accounts-turn.ts';
import { jailNotSynced, syncJailPorts } from './fail2ban.ts';
import { defineOp } from './registry.ts';
import { sshAdmins } from './ssh-admins.ts';
import { VPN_TAG } from './vpn-guards.ts';

async function authorizedKeysPath(
	user: string
): Promise<{ path: string; uid: number; gid: number; home: string }> {
	const u = await accountNamed(user);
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

const hasKey = async (user: string): Promise<boolean> =>
	(await listKeys(user).catch(() => [])).length > 0;

async function fullSshConfig(): Promise<OpResult<'ssh.config'>> {
	const [settings, admins, trial] = await Promise.all([
		sshdConfig(),
		sshAdmins(hasKey),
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
async function goBack({ dropin, port, vpnOnly }: SshBefore): Promise<void> {
	const now = await sshdConfig().catch(() => null);
	const moved = now?.port !== port;
	await mkdir('/etc/ssh/sshd_config.d', { recursive: true });
	if (dropin === null) await rm(SSHD_DROPIN, { force: true });
	else await writeRootFile(SSHD_DROPIN, dropin);
	const { firewall } = platform();
	// the way back in must be open: the rule of the earlier port may have been removed since
	if (moved && (await firewall.status().catch(() => null))?.active)
		await firewall.allow(port, SSH_RULE).catch((err: unknown) => {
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
}
/** The rule the panel opened the earlier port with goes; a rule somebody else made stays. */
async function closeEarlierPort({ port }: SshBefore): Promise<void> {
	if ((await sshdConfig()).ports.includes(port)) return;
	const { firewall } = platform();
	const ours = (await firewall.status()).rules.find(
		(r) => r.comment === SSH_RULE && new RegExp(`^${port}(?:/tcp)?$`).test(r.to)
	);
	if (ours) await firewall.remove(ours.num);
}
onUndo('ssh', goBack, closeEarlierPort);

/**
 * Refuses a change after which no administrator could sign in over SSH any more. A server without
 * sshd has its users managed too. One that has it and does not say its settings is another matter:
 * every read failure used to count as "no sshd" and the check was passed over in silence, at the
 * removal of an account, of sudo rights and of the last key.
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

defineOp('ssh.config.set', (p) => inAccountsTurn(() => setConfig(p)));
async function setConfig(p: OpParams<'ssh.config.set'>) {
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
		if (trial) await cleanup(() => trial.cancel());
		// SSH is back on its port: the door opened for the new one is of no use to it, and stayed
		// open to everybody. Only the rule added here goes.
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
}

defineOp('ssh.keys.list', async ({ user, lines }) => ({ keys: await listKeys(user, lines) }));

defineOp('ssh.keys.add', (p) => inAccountsTurn(() => addKey(p)));
async function addKey({ user, key }: OpParams<'ssh.keys.add'>) {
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
}

defineOp('ssh.keys.remove', (p) => inAccountsTurn(() => removeKey(p)));
async function removeKey({ user, fingerprint }: OpParams<'ssh.keys.remove'>) {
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
}
