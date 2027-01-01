// What is set on the server itself, in a backup: firewall, SSH and fail2ban settings, the people who
// sign in (names, sudo, public keys, disk limits; never a password) and the time zone, swap and
// automatic patches. They are read before the panel's database is copied and travel in it. Putting
// one back is always a choice of its own, never part of "restore everything": these are the
// settings that can shut somebody out of a server, or let somebody in.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import {
	addFirewallRule,
	fail2banStatus,
	firewallStatus,
	setFail2banActive,
	setFail2banConfig,
	setFirewall,
	listShellUsers,
	setSshConfig,
	sshConfig,
	type FirewallRuleInput
} from '#lib/server/security/security.js';
import { agent as liveAgent } from '#lib/server/agent/client.js';
import { quotaStatus, quotaUsage, setDiskLimit } from '#lib/server/host/disk-quota.js';
import { followTimezone } from '#lib/server/host/system-settings.js';
import { getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import type { FirewallRule } from '#lib/shared/agent/ops.js';
import type { ServerPart } from '#lib/restore.js';
import { UNDO_MINUTES } from '#lib/shared/undo.js';
import { lacks, type RestoreContext } from '#lib/server/backup/restore-context.js';
import * as m from '#lib/paraglide/messages.js';
import { errMessage } from '#lib/shared/error-message.js';

export type ServerCopy = SettingValue<'server_copy'>;
/** The agent's own mark on the rules the VPN keeps: they come back with the VPN. */
const VPN_TAG = 'atc-vpn';

type Tried<T> = { value: T } | { err: unknown };
const tried = <T>(work: Promise<T>): Promise<Tried<T>> =>
	work.then(
		(value) => ({ value }),
		(err: unknown) => ({ err })
	);

/**
 * Notes what is set on the server now. A part that cannot be read keeps the copy made last, with
 * the time it was read: one slow answer must not wipe the only good copy.
 * Returns a line for every part that was not read, for the log of the backup.
 */
export async function copyServerSettings(
	db: Db,
	agent?: AgentLike,
	now = new Date()
): Promise<string[]> {
	const d = { agent };
	const [fw, ssh, f2b, users, system] = await Promise.all([
		tried(firewallStatus(d)),
		tried(sshConfig(d)),
		tried(fail2banStatus(d)),
		tried(usersNow(d)),
		tried(systemNow(d))
	]);
	const before = getSetting('server_copy', db);
	const readAt: Record<string, string> = { ...before?.readAt };
	const notes: string[] = [];
	const part = <K extends ServerPart, T>(
		key: K,
		r: Tried<T>,
		shape: (value: T) => ServerCopy[K]
	): ServerCopy[K] => {
		if ('err' in r) {
			const kept = before?.[key] ?? null;
			notes.push(
				`${key} could not be read (${errMessage(r.err)}); ${
					kept === null
						? 'there is no earlier copy of it'
						: `the copy of ${readAt[key] ?? 'an earlier backup'} stays`
				}`
			);
			return kept;
		}
		readAt[key] = now.toISOString();
		return shape(r.value);
	};
	setSetting(
		'server_copy',
		{
			firewall: part('firewall', fw, (v) =>
				v.installed
					? {
							active: v.active,
							rules: v.rules.map(({ to, action, direction, from, v6, comment, ports }) => ({
								to,
								action,
								direction,
								from,
								v6,
								comment,
								ports
							}))
						}
					: null
			),
			ssh: part('ssh', ssh, (v) => ({
				port: v.port,
				permitRootLogin: v.permitRootLogin,
				passwordAuthentication: v.passwordAuthentication
			})),
			fail2ban: part('fail2ban', f2b, (v) =>
				v.installed && v.config ? { active: v.active, config: v.config } : null
			),
			users: part('users', users, (v) => v),
			system: part('system', system, (v) => v),
			readAt
		},
		db
	);
	return notes;
}

type Deps = { agent?: AgentLike };

/** These parts as they are on the server now; throws when one cannot be read. */
export async function serverPartsNow(
	parts: readonly ServerPart[],
	agent?: AgentLike
): Promise<Partial<Record<ServerPart, unknown>>> {
	const d = { agent };
	const read: Record<ServerPart, () => Promise<unknown>> = {
		firewall: () => firewallStatus(d).then(({ active, rules }) => ({ active, rules })),
		ssh: () =>
			sshConfig(d).then(({ port, permitRootLogin, passwordAuthentication }) => ({
				port,
				permitRootLogin,
				passwordAuthentication
			})),
		fail2ban: () => fail2banStatus(d).then(({ active, config }) => ({ active, config })),
		users: () => usersNow(d),
		system: () => systemNow(d)
	};
	const out: Partial<Record<ServerPart, unknown>> = {};
	for (const part of parts) out[part] = await read[part]();
	return out;
}
type SavedUser = NonNullable<ServerCopy['users']>[number];

/** Who signs in to the server now, with the keys as their files have them and the disk limits. */
async function usersNow(d: Deps): Promise<SavedUser[]> {
	const a = d.agent ?? liveAgent;
	const none: Awaited<ReturnType<typeof quotaUsage>> = {};
	const [people, limits] = await Promise.all([listShellUsers(d), quotaUsage(d).catch(() => none)]);
	return Promise.all(
		people.map(async (u) => {
			// the list the page shows has fingerprints only: the keys themselves are asked for here
			// keys that could not be read are not "no keys": the whole part counts as unread then
			const { keys: there } = await a.call('ssh.keys.list', { user: u.name, lines: true });
			const keys = there.flatMap((k) => (k.line ? [k.line] : []));
			const limitKb = limits[u.name]?.limitKb ?? 0;
			return {
				name: u.name,
				sudo: u.sudo,
				keys,
				limitMb: limitKb > 0 ? Math.round(limitKb / 1024) : null
			};
		})
	);
}

async function systemNow(d: Deps): Promise<NonNullable<ServerCopy['system']>> {
	const s = await (d.agent ?? liveAgent).call('system.settings', {});
	return {
		timezone: s.timezone,
		swapBytes: s.swap.totalBytes,
		autoUpdates: s.autoUpdates.installed ? s.autoUpdates.enabled : null
	};
}

export const serverCopyOf = (archived: Db): ServerCopy | null =>
	getSetting('server_copy', archived) ?? null;

type SavedRule = Omit<FirewallRule, 'num'>;
const same = (a: SavedRule, b: SavedRule): boolean =>
	a.to === b.to && a.from === b.from && a.direction === b.direction && a.action === b.action;

/** A saved rule as the panel can add it; null for one it has no form for (outgoing, an interface). */
export function ruleInput(r: SavedRule): FirewallRuleInput[] | null {
	if (!/^in$/i.test(r.direction)) return null;
	const action = r.action.toLowerCase();
	if (action !== 'allow' && action !== 'deny' && action !== 'limit') return null;
	const from = /^anywhere(?: \(v6\))?$/i.test(r.from) ? undefined : r.from;
	if (from && !/^[0-9A-Fa-f:.]+(\/\d{1,3})?$/.test(from)) return null;
	const out: FirewallRuleInput[] = [];
	// an application profile (`OpenSSH`) may have several parts: `80,443/tcp|443/udp`
	for (const part of (r.ports ?? r.to).replace(/ \(v6\)$/, '').split('|')) {
		const found = /^(\d{1,5}(?::\d{1,5})?(?:,\d{1,5}(?::\d{1,5})?)*)(?:\/(tcp|udp))?$/.exec(part);
		if (!found) return null;
		out.push({
			action,
			port: found[1],
			proto: (found[2] as 'tcp' | 'udp' | undefined) ?? 'any',
			...(from ? { from } : {}),
			...(r.comment ? { comment: r.comment } : {})
		});
	}
	return out;
}

/**
 * Adds what is missing here and removes nothing. The agent keeps the SSH port open when it switches
 * the firewall on, and refuses SSH settings with which nobody could sign in.
 */
export async function putServerPart(
	part: ServerPart,
	copy: ServerCopy | null,
	ctx: Pick<RestoreContext, 'emit' | 'missing'>,
	agent?: AgentLike
): Promise<void> {
	const { emit } = ctx;
	const d = { agent };
	const gone = () => new Error(m.restore_error_gone());
	if (part === 'firewall') {
		const saved = copy?.firewall;
		if (!saved) throw gone();
		const now = await firewallStatus(d);
		// blocking and limiting rules first: an allow added before them would win over them
		const order = (r: SavedRule) => (/^allow$/i.test(r.action) ? 1 : 0);
		const skipped: string[] = [];
		for (const r of [...saved.rules].sort((a, b) => order(a) - order(b))) {
			const line = `${r.action} ${r.direction} ${r.to} ← ${r.from}`;
			// one input makes the rule for both address families
			if (r.comment === VPN_TAG || now.rules.some((n) => same(n, r))) continue;
			if (r.v6 && saved.rules.some((o) => !o.v6 && o.to === r.to.replace(/ \(v6\)$/, ''))) continue;
			const inputs = ruleInput(r);
			if (!inputs) {
				skipped.push(line);
				continue;
			}
			emit(`-- ufw ${line}`);
			for (const input of inputs) await addFirewallRule(input, d);
		}
		if (saved.active && !now.active) await setFirewall(true, d);
		for (const line of skipped) lacks(ctx, m.restore_note_rule_skipped({ rule: line }));
		// what can shut somebody out waits to be kept here as anywhere else: said where it is read
		if ((await firewallStatus(d)).undo)
			emit(m.restore_note_trial({ minutes: UNDO_MINUTES.firewall }));
		return;
	}
	if (part === 'ssh') {
		const saved = copy?.ssh;
		if (!saved) throw gone();
		const root = (['yes', 'prohibit-password', 'no'] as const).find(
			(v) => v === saved.permitRootLogin
		);
		const now = await sshConfig(d);
		const set = await setSshConfig(
			{
				...(saved.port !== now.port ? { port: saved.port } : {}),
				...(root && root !== now.permitRootLogin ? { permitRootLogin: root } : {}),
				passwordAuthentication: saved.passwordAuthentication
			},
			d
		);
		emit(m.restore_note_ssh({ port: saved.port }));
		if (set.undo) emit(m.restore_note_trial({ minutes: UNDO_MINUTES.ssh }));
		return;
	}
	if (part === 'users') return putUsers(copy?.users ?? null, ctx, d, gone);
	if (part === 'system') return putSystem(copy?.system ?? null, emit, d, gone);
	const saved = copy?.fail2ban;
	if (!saved) throw gone();
	if (!(await fail2banStatus(d)).installed) throw new Error(m.restore_error_fail2ban_first());
	await setFail2banConfig(saved.config, d);
	await setFail2banActive(saved.active, d);
}

/**
 * The people of the backup who are missing here, without a password; sudo, the keys and the disk
 * limits they had. Nobody and nothing is taken away, and nobody who is here loses a right.
 */
async function putUsers(
	saved: SavedUser[] | null,
	ctx: Pick<RestoreContext, 'emit' | 'missing'>,
	d: Deps,
	gone: () => Error
): Promise<void> {
	if (!saved) throw gone();
	const { emit } = ctx;
	const a = d.agent ?? liveAgent;
	const now = await listShellUsers(d);
	const quota = saved.some((u) => u.limitMb !== null)
		? await quotaStatus(d).catch(() => null)
		: null;
	const limits = quota?.state === 'on' ? await quotaUsage(d).catch(() => null) : null;
	if (saved.some((u) => u.limitMb !== null) && !limits) lacks(ctx, m.restore_note_quota_off());
	for (const u of saved) {
		const here = now.find((n) => n.name === u.name);
		if (!here) {
			emit(`-- useradd ${u.name}`);
			await a.call('users.create', {
				name: u.name,
				home: `/home/${u.name}`,
				shell: '/bin/bash',
				system: false
			});
			emit(m.restore_note_user_created({ name: u.name }));
		}
		if (u.sudo && !here?.sudo && u.name !== 'root') {
			emit(`-- sudo ${u.name}`);
			await a.call('users.setSudo', { name: u.name, sudo: true });
		}
		for (const key of u.keys) {
			// one that is there already is refused as a conflict: that is the state wanted
			const added = await a.call('ssh.keys.add', { user: u.name, key }).then(
				() => true,
				(e: unknown) => {
					if ((e as { code?: string }).code === 'conflict') return false;
					throw e;
				}
			);
			if (added)
				emit(
					`-- ssh key ${u.name}: ${key.split(/\s+/).slice(0, 1).join('')} ${key.split(/\s+/)[2] ?? ''}`
				);
		}
		if (u.limitMb !== null && limits && !(limits[u.name]?.limitKb ?? 0)) {
			emit(`-- quota ${u.name}: ${u.limitMb} MB`);
			await setDiskLimit(u.name, u.limitMb, d);
		}
	}
}

/** Time zone and automatic patches as in the backup; swap only where there is none. */
async function putSystem(
	saved: NonNullable<ServerCopy['system']> | null,
	emit: (line: string) => void,
	d: Deps,
	gone: () => Error
): Promise<void> {
	if (!saved) throw gone();
	const a = d.agent ?? liveAgent;
	const now = await systemNow(d);
	if (saved.timezone !== now.timezone) {
		emit(`-- timezone ${saved.timezone}`);
		await a.call('system.setTimezone', { timezone: saved.timezone });
		if (!d.agent) followTimezone(saved.timezone);
	}
	if (
		saved.autoUpdates !== null &&
		now.autoUpdates !== null &&
		saved.autoUpdates !== now.autoUpdates
	) {
		emit(`-- automatic security patches ${saved.autoUpdates ? 'on' : 'off'}`);
		await a.call('system.setAutoUpdates', { enabled: saved.autoUpdates });
	}
	if (saved.swapBytes > 0 && now.swapBytes === 0) {
		emit(`-- swap ${Math.round(saved.swapBytes / 2 ** 20)} MB`);
		await a.call('system.setSwap', { sizeBytes: saved.swapBytes }, { timeoutMs: 30 * 60_000 });
	}
}
