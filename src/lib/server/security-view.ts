// Read side of the Security page: one loader per tab that turns the agent answers into the plain
// view models the components render, plus the findings count the panel home shows.
import {
	type FirewallStatus,
	fail2banStatus,
	firewallStatus,
	listKeys,
	listShellUsers,
	portCovers,
	securityFindings,
	sshAllowed,
	sshConfig
} from '#lib/server/security.js';
import {
	canRevokeSudo,
	type Fail2banView,
	type FirewallView,
	type SecurityFindingCode,
	type SecurityTab,
	type SshView,
	type UserView
} from '#lib/security.js';
import { Cached } from '#lib/server/cache.js';

const soft = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);

// The home banner only needs the count, so the findings live in the cache: the 5-minute rule run
// refreshes them, every security action drops them, "Yenile" on the home busts them.
const findingsCache = new Cached('security.findings', ['home', 'security'], 5 * 60_000, () =>
	findingsNow()
);
export const cachedFindings = (): Promise<SecurityFindingCode[] | null> => findingsCache.get();
export const refreshFindings = (): Promise<SecurityFindingCode[] | null> => findingsCache.refresh();
export const invalidateFindings = (): void => findingsCache.invalidate();

/** What is wrong right now; `null` when the host cannot be queried. */
export async function findingsNow(): Promise<SecurityFindingCode[] | null> {
	const [fw, ssh, f2b] = await Promise.all([
		soft(firewallStatus()),
		soft(sshConfig()),
		soft(fail2banStatus())
	]);
	return fw && ssh && f2b ? securityFindings(fw, ssh, f2b) : null;
}

export type SecurityData = {
	findings: SecurityFindingCode[];
	firewall: FirewallView | null;
	ssh: SshView | null;
	users: UserView[] | null;
	fail2ban: Fail2banView | null;
};

function toFirewallView(fw: FirewallStatus): FirewallView {
	return {
		installed: fw.installed,
		active: fw.active,
		sshPort: fw.sshPort,
		sshOpen: sshAllowed(fw.rules, fw.sshPort),
		rules: fw.rules.map((r) => ({
			num: r.num,
			to: r.to,
			action: r.action,
			from: r.from,
			v6: r.v6,
			comment: r.comment,
			coversSsh: r.action === 'ALLOW' && r.direction === 'IN' && portCovers(r.to, fw.sshPort)
		}))
	};
}

export async function usersView(): Promise<UserView[] | null> {
	const users = await soft(listShellUsers());
	if (!users) return null;
	return Promise.all(
		users.map(async (u) => ({
			name: u.name,
			uid: u.uid,
			sudo: u.sudo,
			keys: u.keys,
			keyList: await listKeys(u.name).catch(() => []),
			canRevoke: u.sudo && canRevokeSudo(users, u.name),
			canDelete: u.uid !== 0
		}))
	);
}

/** Loads only what the tab shows; the overview needs all three status sources. */
export async function loadSecurity(tab: SecurityTab): Promise<SecurityData> {
	const all = tab === 'overview';
	const [fw, ssh, f2b, users] = await Promise.all([
		all || tab === 'firewall' ? soft(firewallStatus()) : null,
		all || tab === 'ssh' ? soft(sshConfig()) : null,
		all || tab === 'fail2ban' ? soft(fail2banStatus()) : null,
		tab === 'users' ? usersView() : null
	]);
	return {
		findings: all && fw && ssh && f2b ? securityFindings(fw, ssh, f2b) : [],
		firewall: fw && toFirewallView(fw),
		ssh: ssh && { ...ssh },
		users,
		fail2ban: f2b && { ...f2b }
	};
}
