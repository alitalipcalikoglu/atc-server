// Firewall, SSH and fail2ban settings in a backup. They are read before the panel's database is
// copied and travel in it. Putting one back is always a choice of its own, never part of "restore
// everything": these are the settings that can shut somebody out of a server.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Db } from '#lib/server/db/index.js';
import {
	addFirewallRule,
	fail2banStatus,
	firewallStatus,
	setFail2banActive,
	setFail2banConfig,
	setFirewall,
	setSshConfig,
	sshConfig,
	type FirewallRuleInput
} from '#lib/server/security.js';
import { getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import type { FirewallRule } from '#lib/shared/agent/ops.js';
import type { ServerPart } from '#lib/restore.js';
import { UNDO_MINUTES } from '#lib/shared/undo.js';
import * as m from '#lib/paraglide/messages.js';

export type ServerCopy = SettingValue<'server_copy'>;
/** The agent's own mark on the rules the VPN keeps: they come back with the VPN. */
const VPN_TAG = 'atc-vpn';

/** Notes what is set on the server now; a part that cannot be read is left out, never guessed. */
export async function copyServerSettings(db: Db, agent?: AgentLike): Promise<void> {
	const d = { agent };
	const soft = <T>(work: Promise<T>) => work.catch(() => null);
	const [fw, ssh, f2b] = await Promise.all([
		soft(firewallStatus(d)),
		soft(sshConfig(d)),
		soft(fail2banStatus(d))
	]);
	setSetting(
		'server_copy',
		{
			firewall: fw?.installed
				? {
						active: fw.active,
						rules: fw.rules.map(({ to, action, direction, from, v6, comment, ports }) => ({
							to,
							action,
							direction,
							from,
							v6,
							comment,
							ports
						}))
					}
				: null,
			ssh: ssh
				? {
						port: ssh.port,
						permitRootLogin: ssh.permitRootLogin,
						passwordAuthentication: ssh.passwordAuthentication
					}
				: null,
			fail2ban: f2b?.installed && f2b.config ? { active: f2b.active, config: f2b.config } : null
		},
		db
	);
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
	emit: (line: string) => void,
	agent?: AgentLike
): Promise<void> {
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
		for (const line of skipped) emit(m.restore_note_rule_skipped({ rule: line }));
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
	const saved = copy?.fail2ban;
	if (!saved) throw gone();
	if (!(await fail2banStatus(d)).installed) throw new Error(m.restore_error_fail2ban_first());
	await setFail2banConfig(saved.config, d);
	await setFail2banActive(saved.active, d);
}
