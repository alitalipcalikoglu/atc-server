// Host access controls for the Security page: ufw firewall, sshd settings and authorized keys,
// fail2ban and the shell users (password / sudo). Thin, typed wrappers over the agent ops with an
// in-process fake (security-fake.ts) under ATC_E2E_FAKE_STATS=1 so the UI can be tested without root.
import { agentOr } from '#lib/server/agent/checked.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { log } from '#lib/server/log.js';
import type { SecurityFindingCode } from '#lib/security.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import type { FirewallRule, OpParams, OpResult, SshConfig } from '#lib/shared/agent/ops.js';
import type { UndoArea, UndoWaiting } from '#lib/shared/undo.js';

export type FirewallStatus = OpResult<'firewall.status'>;
export type Fail2banStatus = OpResult<'fail2ban.status'>;
export type Fail2banConfig = OpParams<'fail2ban.config.set'>;
export type SshConfigPatch = OpParams<'ssh.config.set'>;
export type FirewallRuleInput = OpParams<'firewall.rule.add'>;
export type ShellUser = OpResult<'users.list'>['users'][number] & {
	sudo: boolean;
	keys: number;
	keyList: OpResult<'ssh.keys.list'>['keys'];
};
import type { AgentLike } from '#lib/server/agent/client.js';
export type { AgentLike };
export const FAIL2BAN_INSTALL_JOB = 'fail2ban.install';
export const DEFAULT_FAIL2BAN: Fail2banConfig = {
	maxretry: 5,
	findtime: '10m',
	bantime: '1h',
	ignoreip: []
};

type Deps = { agent?: AgentLike };
const standIn = () => import('./security-fake.js').then((f) => f.fakeAgent);
const agentOf = (d: Deps) => agentOr(standIn, d.agent);

// ---- firewall ----------------------------------------------------------------------------------
/**
 * Changes to the firewall in turn, the VPN's own included: applying the VPN rewrites its tagged
 * ufw rules and so renumbers the others. A rule is found and deleted in one turn, never by a number
 * read before another change moved it.
 */
export const firewallTurn = oneAtATime();
export const firewallStatus = (d: Deps = {}) => agentOf(d).call('firewall.status', {});
export const setFirewall = (active: boolean, d: Deps = {}) =>
	firewallTurn(() => agentOf(d).call('firewall.set', { active }, { timeoutMs: 120_000 }));
export const addFirewallRule = (rule: FirewallRuleInput, d: Deps = {}) =>
	firewallTurn(() => agentOf(d).call('firewall.rule.add', rule, { timeoutMs: 60_000 }));
/** Deletes the rule that reads like `rule` now; false when it is gone. */
export const deleteFirewallRule = (
	rule: Pick<FirewallRule, 'action' | 'to' | 'from'>,
	d: Deps = {}
): Promise<boolean> =>
	firewallTurn(async () => {
		const now = (await firewallStatus(d)).rules.find(
			(r) => r.action === rule.action && r.to === rule.to && r.from === rule.from
		);
		if (!now) return false;
		await agentOf(d).call('firewall.rule.delete', { num: now.num }, { timeoutMs: 60_000 });
		return true;
	});

// ---- changes on trial (shared/undo.ts) ---------------------------------------------------------
export const keepChange = (area: UndoArea, d: Deps = {}) =>
	firewallTurn(() => agentOf(d).call('undo.keep', { area }, { timeoutMs: 60_000 }));
export const undoChange = (area: UndoArea, d: Deps = {}) =>
	firewallTurn(() => agentOf(d).call('undo.now', { area }, { timeoutMs: 180_000 }));
export const ackUndone = (area: UndoArea, d: Deps = {}) =>
	agentOf(d).call('undo.ack', { area }, { timeoutMs: 30_000 });

// ---- ssh ---------------------------------------------------------------------------------------
export const sshConfig = (d: Deps = {}) => agentOf(d).call('ssh.config', {});
export const setSshConfig = (patch: SshConfigPatch, d: Deps = {}) =>
	agentOf(d).call('ssh.config.set', patch, { timeoutMs: 120_000 });
export const listKeys = (user: string, d: Deps = {}) =>
	agentOf(d)
		.call('ssh.keys.list', { user })
		.then((r) => r.keys);
export const addKey = (user: string, key: string, d: Deps = {}) =>
	agentOf(d)
		.call('ssh.keys.add', { user, key })
		.then((r) => r.key);
export const removeKey = (user: string, fingerprint: string, d: Deps = {}) =>
	agentOf(d).call('ssh.keys.remove', { user, fingerprint });

// ---- users -------------------------------------------------------------------------------------
/** Human shell users (uid 0 or ≥ 1000 with a login shell) with sudo membership and key count. */
export async function listShellUsers(d: Deps = {}): Promise<ShellUser[]> {
	const a = agentOf(d);
	const { users } = await a.call('users.list', {});
	const human = users.filter(
		(u) =>
			(u.uid === 0 || (u.uid >= 1000 && u.uid < 60000)) &&
			!u.shell.endsWith('nologin') &&
			!u.shell.endsWith('/false')
	);
	// groups and keys of every user at once (two agent calls per user, none waiting on another)
	return Promise.all(
		human.map(async (u) => {
			const [g, keyList] = await Promise.all([
				u.uid === 0
					? Promise.resolve({ groups: ['root'], sudo: true })
					: a.call('users.groups', { name: u.name }).catch(() => ({ groups: [], sudo: false })),
				a.call('ssh.keys.list', { user: u.name }).then(
					(r) => r.keys,
					() => [] as OpResult<'ssh.keys.list'>['keys']
				)
			]);
			return { ...u, sudo: g.sudo, keys: keyList.length, keyList };
		})
	);
}
export const setUserPassword = (name: string, password: string, d: Deps = {}) =>
	agentOf(d).call('users.setPassword', { name, password });

/** A new login user: bash shell, home under /home, the given password, sudo when asked. */
export async function createShellUser(
	input: { name: string; password: string; sudo: boolean },
	d: Deps = {}
): Promise<void> {
	const a = agentOf(d);
	const made = await a.call('users.create', {
		name: input.name,
		home: `/home/${input.name}`,
		shell: '/bin/bash',
		system: false
	});
	try {
		await a.call('users.setPassword', { name: input.name, password: input.password });
		if (input.sudo) await a.call('users.setSudo', { name: input.name, sudo: true });
	} catch (err) {
		// a half-made account nobody can sign in to would only hold the name: tried again, it was taken
		// Its folder goes along only when it was made with it: one that was there holds somebody's files
		await deleteShellUser(input.name, made.homeMade === true, d).catch((e: unknown) =>
			log.warn({ err: e, user: input.name }, 'half-made account not removed')
		);
		throw err;
	}
}

/** How long the removal of an account with its folder is waited for. */
export const USER_DELETE_MS = 30 * 60_000;
export const deleteShellUser = (name: string, removeHome: boolean, d: Deps = {}) =>
	// a large home folder takes what it takes: the account goes first, the folder after it
	agentOf(d).call('users.delete', { name, removeHome }, { timeoutMs: USER_DELETE_MS });

/** The home folder of every user, as the server has it (not always `/home/<name>`). */
export async function userHomes(d: Deps = {}): Promise<Record<string, string>> {
	const { users } = await agentOf(d).call('users.list', {});
	return Object.fromEntries(users.map((u) => [u.name, u.home]));
}

/** Names a terminal can be opened as: root first, then the human login users. */
export async function listLoginUsers(d: Deps = {}): Promise<string[]> {
	const { users } = await agentOf(d).call('users.list', {});
	return users
		.filter(
			(u) =>
				u.uid === 0 ||
				(u.uid >= 1000 &&
					u.uid < 60000 &&
					!u.shell.endsWith('nologin') &&
					!u.shell.endsWith('/false'))
		)
		.sort((x, y) => x.uid - y.uid)
		.map((u) => u.name);
}
export const setUserSudo = (name: string, sudo: boolean, d: Deps = {}) =>
	agentOf(d).call('users.setSudo', { name, sudo });

// ---- fail2ban ----------------------------------------------------------------------------------
export const fail2banStatus = (d: Deps = {}) =>
	agentOf(d).call('fail2ban.status', {}, { timeoutMs: 30_000 });
export const setFail2banActive = (active: boolean, d: Deps = {}) =>
	agentOf(d).call('fail2ban.set', { active }, { timeoutMs: 120_000 });
export const setFail2banConfig = (c: Fail2banConfig, d: Deps = {}) =>
	agentOf(d).call('fail2ban.config.set', c, { timeoutMs: 120_000 });
export const banIp = (jail: string, ip: string, unban: boolean, d: Deps = {}) =>
	agentOf(d).call('fail2ban.ban', { jail, ip, unban });
export function installFail2ban(d: Deps = {}): Job {
	const a = agentOf(d);
	return startJob(
		FAIL2BAN_INSTALL_JOB,
		async (emit) => {
			await a.call(
				'fail2ban.install',
				{},
				{
					timeoutMs: 900_000,
					onEvent: (_e, data) => emit(String((data as { line?: string }).line ?? ''))
				}
			);
			emit('fail2ban active');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** A short list of what is wrong, for the Security overview and the home page warning. */
export type SecurityFinding = SecurityFindingCode;
export function securityFindings(
	fw: FirewallStatus,
	ssh: SshConfig & { undo?: UndoWaiting },
	f2b: Fail2banStatus,
	/** Containers the internet reaches; `null` when Docker is there and did not say. */
	dockerOpen: readonly unknown[] | null = [],
	/** VPN-only ports that are open right now, and whether that could be read. */
	vpn: { unguarded: readonly string[]; known: boolean } = { unguarded: [], known: true },
	/** The panel is opened over plain http: its password and its session cross the network as they are. */
	plainHttp = false
): SecurityFinding[] {
	const out: SecurityFinding[] = [];
	// first: everything else on the page is managed through it (audit 2026-12-23: nothing said so)
	if (plainHttp) out.push('panel_plain_http');
	if (!fw.installed) out.push('firewall_missing');
	else if (!fw.active) out.push('firewall_off');
	// not known is not "none" (audit 2026-12-23: it counted as none, and the page said all was well)
	else if (dockerOpen === null) out.push('docker_unread');
	else if (dockerOpen.length) out.push('docker_ports_open');
	if (vpn.unguarded.length) out.push('vpn_ports_unguarded');
	// not known is not "closed" (review 2026-12-25)
	if (!vpn.known) out.push('vpn_ports_unread');
	if (ssh.passwordAuthentication) out.push('ssh_password_on');
	if (ssh.permitRootLogin === 'yes') out.push('ssh_root_password');
	// a change on trial goes back unless somebody keeps it: said where the other warnings are
	if (ssh.undo) out.push('ssh_change_waiting');
	if (fw.undo) out.push('firewall_change_waiting');
	if (!f2b.installed) out.push('fail2ban_missing');
	else if (!f2b.active) out.push('fail2ban_inactive');
	return out;
}
