// Host access controls for the Security page: ufw firewall, sshd settings and authorized keys,
// fail2ban and the shell users (password / sudo). Thin, typed wrappers over the agent ops with an
// in-process fake under ATC_E2E_FAKE_STATS=1 so the UI can be tested without root.
import { fake } from '#lib/server/fake.js';
import { oneAtATime } from '#lib/server/one-at-a-time.js';
import { createHash } from 'node:crypto';
import type { SecurityFindingCode } from '#lib/security.js';
import { agent } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { locksOut, type SshChange } from '#lib/shared/ssh-access.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import type { FirewallRule, OpParams, OpResult, SshConfig, SshKey } from '#lib/shared/agent/ops.js';
import {
	ruleLetsIn,
	ruleRefuses,
	sshTightens,
	UNDO_MINUTES,
	type UndoArea,
	type UndoDone,
	type UndoWaiting
} from '#lib/shared/undo.js';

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

// ---- fake --------------------------------------------------------------------------------------
type FakeState = {
	firewall: { installed: boolean; active: boolean; rules: FirewallRule[] };
	ssh: Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey' | 'admins'>;
	keys: Record<string, SshKey[]>;
	users: { name: string; uid: number; sudo: boolean }[];
	fail2ban: {
		installed: boolean;
		active: boolean;
		config: Fail2banConfig | null;
		banned: string[];
		totalBanned: number;
	};
	/** sshd starts with neither the new settings nor the earlier ones */
	sshDown?: boolean;
	/** Changes on trial, each with the state to go back to; and how the last ones ended. */
	undo: { [A in UndoArea]?: UndoWaiting & { restore: FakeState[A] } };
	undone: { [A in UndoArea]?: UndoDone };
};
const initialFake = (): FakeState => ({
	firewall: {
		installed: true,
		active: false,
		rules: []
	},
	ssh: {
		port: 22,
		ports: [22],
		permitRootLogin: 'prohibit-password',
		passwordAuthentication: true,
		pubkeyAuthentication: true
	},
	keys: {
		atc: [
			{
				type: 'ED25519',
				fingerprint: 'SHA256:fakeFingerprintAtcLaptop000000000000000000000',
				bits: 256,
				comment: 'atc@laptop'
			}
		]
	},
	users: [
		{ name: 'root', uid: 0, sudo: true },
		{ name: 'atc', uid: 1000, sudo: true },
		{ name: 'deploy', uid: 1001, sudo: false }
	],
	fail2ban: { installed: false, active: false, config: null, banned: [], totalBanned: 0 },
	undo: {},
	undone: {}
});
let fakeState = initialFake();
export function fakeSecurity(): FakeState {
	return fakeState;
}
export function resetFakeSecurity(): void {
	fakeState = initialFake();
}
/** What the agent reads from the server: every fake user but root has a password. */
function fakeSshConfig(f = fakeState): SshConfig {
	const admins = f.users
		.filter((u) => u.sudo)
		.map((u) => ({
			name: u.name,
			key: (f.keys[u.name]?.length ?? 0) > 0,
			password: u.name !== 'root'
		}));
	return {
		...f.ssh,
		sudoUsersWithKeys: admins.filter((u) => u.key).map((u) => u.name),
		rootHasKey: admins.some((u) => u.name === 'root' && u.key),
		admins
	};
}
/** Like the agent: a change that can shut somebody out is on trial, with the state from before. */
function fakeArm(area: UndoArea, f = fakeState): void {
	const now = Date.now();
	const wait = (Number(process.env.ATC_FAKE_UNDO_SECONDS) || UNDO_MINUTES[area] * 60) * 1000;
	const had = f.undo[area];
	const waiting = {
		armedAt: had?.armedAt ?? new Date(now).toISOString(),
		deadline: new Date(now + wait).toISOString()
	};
	if (area === 'ssh')
		f.undo.ssh = { ...waiting, restore: f.undo.ssh?.restore ?? structuredClone(f.ssh) };
	else
		f.undo.firewall = {
			...waiting,
			restore: f.undo.firewall?.restore ?? structuredClone(f.firewall)
		};
	delete f.undone[area];
}
function fakeUndo(area: UndoArea, f = fakeState): boolean {
	const waiting = f.undo[area];
	if (!waiting) return false;
	if (area === 'ssh') f.ssh = f.undo.ssh!.restore;
	else f.firewall = f.undo.firewall!.restore;
	delete f.undo[area];
	f.undone[area] = { at: new Date().toISOString(), ok: true };
	return true;
}
/** What the timer of the real agent does: a change nobody kept in time goes back. */
function fakeDue(f = fakeState): void {
	for (const area of ['ssh', 'firewall'] as const) {
		const waiting = f.undo[area];
		if (waiting && Date.parse(waiting.deadline) <= Date.now()) fakeUndo(area, f);
	}
}
const fakeTrial = (area: UndoArea, f = fakeState): { undo?: UndoWaiting; undone?: UndoDone } => {
	const waiting = f.undo[area];
	return {
		...(waiting && { undo: { deadline: waiting.deadline, armedAt: waiting.armedAt } }),
		...(f.undone[area] && { undone: f.undone[area] })
	};
};
/** Like the agent: no change may leave nobody who can sign in. */
function fakeKeepSomebodyIn(change: SshChange): void {
	if (locksOut(fakeSshConfig(), change))
		throw new AgentError('forbidden', 'nobody could sign in over SSH any more', {
			reason: 'ssh_lockout'
		});
}
const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		await new Promise((r) => setTimeout(r, 10));
		const f = fakeState;
		fakeDue(f);
		switch (op) {
			case 'firewall.status':
				return {
					tool: 'ufw',
					installed: f.firewall.installed,
					active: f.firewall.active,
					defaultIncoming: f.firewall.active ? 'deny' : null,
					defaultOutgoing: f.firewall.active ? 'allow' : null,
					rules: f.firewall.active ? f.firewall.rules : [],
					sshPorts: f.ssh.ports,
					...fakeTrial('firewall', f)
				} as OpResult<typeof op>;
			case 'undo.keep': {
				const { area } = params as OpParams<'undo.keep'>;
				const kept = f.undo[area] !== undefined;
				delete f.undo[area];
				return { ok: true, kept } as OpResult<typeof op>;
			}
			case 'undo.now': {
				const { area } = params as OpParams<'undo.now'>;
				return { ok: true, undone: fakeUndo(area, f) } as OpResult<typeof op>;
			}
			case 'undo.ack':
				// the page goes on showing how the trial ended
				return { ok: true } as OpResult<typeof op>;
			case 'firewall.set': {
				const p = params as OpParams<'firewall.set'>;
				const before = structuredClone(f.firewall);
				// like the agent: turning it on is on trial, with the firewall from before
				if (p.active && !f.firewall.active) fakeArm('firewall', f);
				f.firewall.active = p.active;
				// like the agent: SSH and the web ports are allowed before the firewall goes up
				if (p.active) {
					const shut = f.firewall.rules.find(
						(r) => r.action === 'DENY' && f.ssh.ports.some((port) => r.to === `${port}/tcp`)
					);
					if (shut) {
						f.firewall.active = false;
						// refused: nothing is on trial that was not before
						if (!before.active && f.undo.firewall?.restore.active === false) delete f.undo.firewall;
						throw new AgentError('conflict', 'a firewall rule shuts SSH for everyone', {
							reason: 'ssh_denied',
							command: `ufw delete deny ${shut.to}`
						});
					}
					for (const [to, comment] of [
						...f.ssh.ports.map((p) => [`${p}/tcp`, 'ssh (atc)'] as const),
						['80,443/tcp', 'web (atc)'] as const
					])
						if (!f.firewall.rules.some((r) => r.to === to))
							f.firewall.rules.push({
								num: f.firewall.rules.length + 1,
								to,
								action: 'ALLOW',
								direction: 'IN',
								from: 'Anywhere',
								v6: false,
								comment
							});
				}
				return { ok: true, active: p.active } as OpResult<typeof op>;
			}
			case 'firewall.rule.add': {
				const p = params as OpParams<'firewall.rule.add'>;
				if (f.firewall.active && ruleRefuses(p.action)) fakeArm('firewall', f);
				f.firewall.rules.push({
					num: f.firewall.rules.length + 1,
					to: `${p.port}${p.proto === 'any' ? '' : `/${p.proto}`}`,
					action: p.action.toUpperCase(),
					direction: 'IN',
					from: p.from ?? 'Anywhere',
					v6: false,
					comment: p.comment ?? null
				});
				return { ok: true } as OpResult<typeof op>;
			}
			case 'firewall.rule.delete': {
				const p = params as OpParams<'firewall.rule.delete'>;
				const rule = f.firewall.active && f.firewall.rules.find((r) => r.num === p.num);
				if (rule && ruleLetsIn(rule.action)) fakeArm('firewall', f);
				f.firewall.rules = f.firewall.rules
					.filter((r) => r.num !== p.num)
					.map((r, i) => ({ ...r, num: i + 1 }));
				return { ok: true } as OpResult<typeof op>;
			}
			case 'ssh.config':
				return { ...fakeSshConfig(), ...fakeTrial('ssh', f) } as OpResult<typeof op>;
			case 'ssh.config.set': {
				const p = params as SshConfigPatch;
				if (p.passwordAuthentication === false && fakeSshConfig().sudoUsersWithKeys.length === 0)
					throw new Error('no sudo user has an authorized key; password login stays on');
				if (
					p.permitRootLogin === 'prohibit-password' &&
					f.ssh.permitRootLogin !== 'prohibit-password' &&
					!(f.keys.root?.length ?? 0)
				)
					throw new Error(
						'root has no authorized key; key-only root login would let nobody in as root'
					);
				fakeKeepSomebodyIn(p);
				if (f.sshDown)
					throw new AgentError('exec_failed', 'the SSH server does not start', {
						reason: 'ssh_down',
						unit: 'ssh.service'
					});
				const next = {
					...f.ssh,
					...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)),
					...(p.port !== undefined && { ports: [p.port] })
				};
				if (sshTightens(f.ssh, next)) fakeArm('ssh', f);
				f.ssh = next;
				return { ...fakeSshConfig(), ...fakeTrial('ssh', f) } as OpResult<typeof op>;
			}
			case 'ssh.keys.list': {
				const p = params as OpParams<'ssh.keys.list'>;
				return { keys: f.keys[p.user] ?? [] } as OpResult<typeof op>;
			}
			case 'ssh.keys.add': {
				const p = params as OpParams<'ssh.keys.add'>;
				const m = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)\s+(\S+)(?:\s+(.*))?$/.exec(
					p.key.trim()
				);
				if (!m) throw new Error('not a valid public key');
				// as ssh-keygen -l: the SHA-256 of the key blob (every ed25519 blob starts alike)
				const fingerprint = `SHA256:${createHash('sha256')
					.update(Buffer.from(m[2], 'base64'))
					.digest('base64')
					.replace(/=+$/, '')}`;
				// like the agent: the same key twice is refused
				if ((f.keys[p.user] ?? []).some((k) => k.fingerprint === fingerprint))
					throw new Error('key already present');
				const key: SshKey = {
					type: m[1] === 'ssh-rsa' ? 'RSA' : m[1] === 'ssh-ed25519' ? 'ED25519' : 'ECDSA',
					fingerprint,
					bits: m[1] === 'ssh-rsa' ? 3072 : 256,
					comment: m[3] ?? ''
				};
				(f.keys[p.user] ??= []).push(key);
				return { ok: true, key } as OpResult<typeof op>;
			}
			case 'ssh.keys.remove': {
				const p = params as OpParams<'ssh.keys.remove'>;
				if (f.keys[p.user]?.length === 1) fakeKeepSomebodyIn({ loseKey: p.user });
				f.keys[p.user] = (f.keys[p.user] ?? []).filter((k) => k.fingerprint !== p.fingerprint);
				return { ok: true } as OpResult<typeof op>;
			}
			case 'users.list':
				return {
					users: f.users.map((u) => ({
						name: u.name,
						uid: u.uid,
						gid: u.uid,
						home: u.uid === 0 ? '/root' : `/home/${u.name}`,
						shell: '/bin/bash',
						system: false
					}))
				} as OpResult<typeof op>;
			case 'users.groups': {
				const p = params as OpParams<'users.groups'>;
				const u = f.users.find((x) => x.name === p.name);
				return {
					groups: u?.sudo ? [p.name, 'sudo'] : [p.name],
					sudo: Boolean(u?.sudo)
				} as OpResult<typeof op>;
			}
			case 'users.setSudo': {
				const p = params as OpParams<'users.setSudo'>;
				if (!p.sudo) fakeKeepSomebodyIn({ removeAdmin: p.name });
				const u = f.users.find((x) => x.name === p.name);
				if (u) u.sudo = p.sudo;
				return { ok: true } as OpResult<typeof op>;
			}
			case 'users.create': {
				const p = params as OpParams<'users.create'>;
				if (f.users.some((u) => u.name === p.name))
					throw new Error(`user ${p.name} already exists`);
				const uid = 1000 + f.users.length;
				f.users.push({ name: p.name, uid, sudo: false });
				return { ok: true, uid, gid: uid } as OpResult<typeof op>;
			}
			case 'users.delete': {
				const p = params as OpParams<'users.delete'>;
				fakeKeepSomebodyIn({ removeAdmin: p.name });
				f.users = f.users.filter((u) => u.name !== p.name);
				return { ok: true } as OpResult<typeof op>;
			}
			case 'users.setPassword':
				return { ok: true } as OpResult<typeof op>;
			case 'fail2ban.status': {
				const b = f.fail2ban;
				return {
					installed: b.installed,
					active: b.active,
					config: b.config,
					jails: b.active
						? [
								{
									name: 'sshd',
									currentlyFailed: 1,
									totalFailed: 12,
									currentlyBanned: b.banned.length,
									totalBanned: b.totalBanned,
									bannedIps: b.banned
								}
							]
						: []
				} as OpResult<typeof op>;
			}
			case 'fail2ban.install':
				opts?.onEvent?.('log', { line: 'Setting up fail2ban ...' });
				f.fail2ban = {
					...f.fail2ban,
					installed: true,
					active: true,
					config: f.fail2ban.config ?? DEFAULT_FAIL2BAN,
					// a server on the internet: more banned addresses than one page of the list
					banned: Array.from({ length: 150 }, (_, i) => `198.51.100.${i + 1}`),
					totalBanned: 150
				};
				return { ok: true } as OpResult<typeof op>;
			case 'fail2ban.set': {
				const p = params as OpParams<'fail2ban.set'>;
				f.fail2ban.active = p.active;
				// stopping fail2ban lifts its bans
				if (!p.active) f.fail2ban.banned = [];
				return { ok: true, active: p.active } as OpResult<typeof op>;
			}
			case 'fail2ban.config.set':
				f.fail2ban.config = params as Fail2banConfig;
				f.fail2ban.banned = f.fail2ban.banned.filter(
					(ip) => !(params as Fail2banConfig).ignoreip.includes(ip)
				);
				return { ok: true } as OpResult<typeof op>;
			case 'fail2ban.ban': {
				const p = params as OpParams<'fail2ban.ban'>;
				if (p.unban) f.fail2ban.banned = f.fail2ban.banned.filter((ip) => ip !== p.ip);
				else if (!f.fail2ban.banned.includes(p.ip)) {
					f.fail2ban.banned.push(p.ip);
					f.fail2ban.totalBanned++;
				}
				return { ok: true } as OpResult<typeof op>;
			}
			default:
				return { ok: true } as OpResult<typeof op>;
		}
	}
};
const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? (fake() ? fakeAgent : agent);
type Deps = { agent?: AgentLike };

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
	await a.call('users.create', {
		name: input.name,
		home: `/home/${input.name}`,
		shell: '/bin/bash',
		system: false
	});
	await a.call('users.setPassword', { name: input.name, password: input.password });
	if (input.sudo) await a.call('users.setSudo', { name: input.name, sudo: true });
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
	/** VPN-only ports the agent could not close on Docker's path yet. */
	unguarded: readonly unknown[] = [],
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
	if (unguarded.length) out.push('vpn_ports_unguarded');
	if (ssh.passwordAuthentication) out.push('ssh_password_on');
	if (ssh.permitRootLogin === 'yes') out.push('ssh_root_password');
	// a change on trial goes back unless somebody keeps it: said where the other warnings are
	if (ssh.undo) out.push('ssh_change_waiting');
	if (fw.undo) out.push('firewall_change_waiting');
	if (!f2b.installed) out.push('fail2ban_missing');
	else if (!f2b.active) out.push('fail2ban_inactive');
	return out;
}
