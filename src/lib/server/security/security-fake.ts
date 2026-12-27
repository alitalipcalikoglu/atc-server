// The agent of the browser tests for the Security page: a firewall, an SSH server, its keys, the
// users and fail2ban in memory, with the refusals of the real one.
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import type { AgentLike } from '#lib/server/agent/agent-like.js';
import type { FirewallRule, OpParams, OpResult, SshConfig, SshKey } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { locksOut, type SshChange } from '#lib/shared/ssh-access.js';
import {
	ruleLetsIn,
	ruleRefuses,
	sshTightens,
	UNDO_MINUTES,
	type UndoArea,
	type UndoDone,
	type UndoWaiting
} from '#lib/shared/undo.js';

type Fail2banConfig = OpParams<'fail2ban.config.set'>;
type SshConfigPatch = OpParams<'ssh.config.set'>;
/** What fail2ban is set to when the panel installs it. */
const DEFAULT_FAIL2BAN: Fail2banConfig = {
	maxretry: 5,
	findtime: '10m',
	bantime: '1h',
	ignoreip: []
};

type FakeState = {
	firewall: { installed: boolean; active: boolean; rules: FirewallRule[] };
	ssh: Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey' | 'admins'>;
	keys: Record<string, SshKey[]>;
	users: { name: string; uid: number; sudo: boolean; home?: string; shell?: string }[];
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
/** The account, or the refusal of the tool that looks for it (`userdel`, `usermod`, `chpasswd`). */
function fakeUser(name: string, code: 'not_found' | 'exec_failed' = 'exec_failed') {
	const u = fakeState.users.find((x) => x.name === name);
	if (!u) throw new AgentError(code, `user ${name} not found`);
	return u;
}
/** Accounts of the system: never made or removed by the panel. */
const RESERVED = new Set(['root', 'atc-panel', 'caddy', 'www-data', 'nobody', 'sshd']);
function notReserved(name: string): void {
	if (RESERVED.has(name)) throw new AgentError('forbidden', `${name} is reserved`);
}
/** root is not the panel's to change. */
function notRoot(name: string): void {
	if (name === 'root') throw new AgentError('forbidden', 'root is not managed here');
}
export const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		await sleep(10);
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
					throw new AgentError('forbidden', 'no sudo user has an authorized key', {
						reason: 'no_keys'
					});
				if (
					p.permitRootLogin === 'prohibit-password' &&
					f.ssh.permitRootLogin !== 'prohibit-password' &&
					!(f.keys.root?.length ?? 0)
				)
					throw new AgentError('forbidden', 'root has no authorized key', {
						reason: 'no_root_key'
					});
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
				fakeUser(p.user, 'not_found');
				return { keys: f.keys[p.user] ?? [] } as OpResult<typeof op>;
			}
			case 'ssh.keys.add': {
				const p = params as OpParams<'ssh.keys.add'>;
				const m = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)\s+(\S+)(?:\s+(.*))?$/.exec(
					p.key.trim()
				);
				const blob = m?.[2];
				if (!m || !blob) throw new AgentError('bad_request', 'not a valid public key');
				fakeUser(p.user, 'not_found');
				// as ssh-keygen -l: the SHA-256 of the key blob (every ed25519 blob starts alike)
				const fingerprint = `SHA256:${createHash('sha256')
					.update(Buffer.from(blob, 'base64'))
					.digest('base64')
					.replace(/=+$/, '')}`;
				// like the agent: the same key twice is refused
				if ((f.keys[p.user] ?? []).some((k) => k.fingerprint === fingerprint))
					throw new AgentError('conflict', 'key already present');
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
				fakeUser(p.user, 'not_found');
				if (!f.keys[p.user]?.some((k) => k.fingerprint === p.fingerprint))
					throw new AgentError('not_found', 'key not found');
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
						home: u.home ?? (u.uid === 0 ? '/root' : `/home/${u.name}`),
						shell: u.shell ?? '/bin/bash',
						system: u.uid > 0 && u.uid < 1000
					}))
				} as OpResult<typeof op>;
			case 'users.groups': {
				const p = params as OpParams<'users.groups'>;
				const { sudo } = fakeUser(p.name, 'not_found');
				return { groups: sudo ? [p.name, 'sudo'] : [p.name], sudo } as OpResult<typeof op>;
			}
			case 'users.setSudo': {
				const p = params as OpParams<'users.setSudo'>;
				notRoot(p.name);
				const u = fakeUser(p.name);
				if (!p.sudo) fakeKeepSomebodyIn({ removeAdmin: p.name });
				u.sudo = p.sudo;
				return { ok: true } as OpResult<typeof op>;
			}
			case 'users.create': {
				const p = params as OpParams<'users.create'>;
				notReserved(p.name);
				if (f.users.some((u) => u.name === p.name))
					throw new AgentError('conflict', `user ${p.name} already exists`);
				const ids = f.users.map((u) => u.uid);
				// as useradd: the accounts of programs count down from 999, those of people up from 1000
				const uid = p.system
					? Math.min(1000, ...ids.filter((id) => id > 0)) - 1
					: Math.max(999, ...ids) + 1;
				f.users.push({ name: p.name, uid, sudo: false, home: p.home, shell: p.shell });
				return { ok: true, uid, gid: uid, homeMade: true } as OpResult<typeof op>;
			}
			case 'users.delete': {
				const p = params as OpParams<'users.delete'>;
				notReserved(p.name);
				fakeUser(p.name);
				fakeKeepSomebodyIn({ removeAdmin: p.name });
				delete f.keys[p.name];
				f.users = f.users.filter((u) => u.name !== p.name);
				return { ok: true } as OpResult<typeof op>;
			}
			case 'users.setPassword':
				notRoot((params as OpParams<'users.setPassword'>).name);
				fakeUser((params as OpParams<'users.setPassword'>).name);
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
				throw new AgentError('unknown_op', `no stand-in for ${op}`);
		}
	}
};
