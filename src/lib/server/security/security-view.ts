// Read side of the Security page: one loader per tab that turns the agent answers into the plain
// view models the components render, plus the findings count the panel home shows.
import type { RequestEvent } from '@sveltejs/kit';
import { openToInternet } from '#lib/docker.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { jobHooks } from '#lib/server/platform/jobs.js';
import {
	FAIL2BAN_INSTALL_JOB,
	type FirewallStatus,
	fail2banStatus,
	firewallStatus,
	listShellUsers,
	securityFindings,
	sshConfig
} from '#lib/server/security/security.js';
import {
	canRevokeSudo,
	bansPage,
	type Fail2banView,
	type FirewallView,
	type SecurityFindingCode,
	type SecurityTab,
	type SshView,
	type UserView,
	undoView
} from '#lib/security.js';
import { ruleCovers, sshReach } from '#lib/shared/firewall.js';
import { Cached } from '#lib/server/platform/cache.js';
import { vpnGuards } from '#lib/server/vpn/view.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { log } from '#lib/server/log.js';
import { config } from '#lib/server/config.js';

const soft = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);

// The home banner only needs the count, so the findings live in the cache: the half-hourly rule run
// refreshes them, every security action drops them, "Yenile" on the home busts them.
export const FINDINGS_TTL_MS = 35 * 60_000;
const findingsCache = new Cached('security.findings', ['home', 'security'], FINDINGS_TTL_MS, () =>
	findingsNow()
);
/**
 * What the page shows of the firewall and of fail2ban, for a few seconds: each answer starts two to
 * three programs, and the page asks again with every event of the server and in every open tab. A
 * change made here, and its refresh button, ask anew.
 */
const PAGE_TTL_MS = 5_000;
const pageFirewall = new Cached('security.firewall', ['security'], PAGE_TTL_MS, () =>
	firewallStatus()
);
const pageFail2ban = new Cached('security.fail2ban', ['security'], PAGE_TTL_MS, () =>
	fail2banStatus()
);
const askAnew = (): void => {
	for (const c of [findingsCache, pageFirewall, pageFail2ban]) c.invalidate();
};
export const cachedFindings = (): Promise<SecurityFindingCode[] | null> => findingsCache.get();
/** Runs a security action and drops the cached findings once it has changed the host. */
export const refreshingFindings =
	<T>(act: (event: RequestEvent) => T | Promise<T>) =>
	async (event: RequestEvent): Promise<T> => {
		try {
			return await act(event);
		} finally {
			askAnew();
		}
	};
// the fail2ban install runs as a job: its findings change when the job ends, not when it starts
jobHooks.finished.push((j) => {
	if (j.kind === FAIL2BAN_INSTALL_JOB) askAnew();
});
export const refreshFindings = (): Promise<SecurityFindingCode[] | null> => findingsCache.refresh();
export const invalidateFindings = askAnew;

/**
 * A result with a check that could not be made is asked for again after this long, not kept for
 * its half hour: what it could not see may be open.
 */
export const PARTIAL_TTL_MS = 60_000;

/** What is wrong right now; `null` when the host cannot be queried. */
export async function findingsNow(): Promise<SecurityFindingCode[] | null> {
	const [fw, ssh, f2b, open, vpn] = await Promise.all([
		soft(firewallStatus()),
		soft(sshConfig()),
		soft(fail2banStatus()),
		dockerOpen(),
		vpnGuards()
	]);
	if (open === null || !vpn.known)
		setTimeout(() => findingsCache.invalidate(), PARTIAL_TTL_MS).unref();
	return fw && ssh && f2b
		? securityFindings(fw, ssh, f2b, open, vpn, !config.SESSION_SECURE)
		: null;
}

export type SecurityData = {
	findings: SecurityFindingCode[];
	firewall: FirewallView | null;
	ssh: SshView | null;
	users: UserView[] | null;
	fail2ban: Fail2banView | null;
};

type DockerOpen = FirewallView['dockerOpen'] | null;
/**
 * The containers whose ports the internet reaches. None without Docker; `null` when Docker is there
 * and did not answer, which is no clean result (before: it read as one, and the overview
 * said that all was well while a database port was open).
 */
export async function dockerOpen(
	list: typeof listContainers = listContainers
): Promise<DockerOpen> {
	try {
		return openToInternet(await list(false));
	} catch (err) {
		// no socket, or nobody behind it: no Docker runs, so nothing of it is open
		if (err instanceof AgentError && err.code === 'not_found') return [];
		log.warn({ err }, 'security: the containers could not be listed');
		return null;
	}
}

function toFirewallView(fw: FirewallStatus, open: DockerOpen): FirewallView {
	return {
		tool: fw.tool,
		installed: fw.installed,
		active: fw.active,
		sshPorts: fw.sshPorts,
		ssh: sshReach(fw.rules, fw.sshPorts, fw.defaultIncoming),
		dockerOpen: open ?? [],
		dockerUnread: open === null,
		undo: undoView(fw.undo),
		undone: fw.undone,
		rules: fw.rules.map((r) => ({
			num: r.num,
			to: r.to,
			action: r.action,
			from: r.from,
			v6: r.v6,
			comment: r.comment,
			coversSsh:
				/^(ALLOW|LIMIT)$/.test(r.action) &&
				r.direction === 'IN' &&
				fw.sshPorts.some((p) => ruleCovers(r, p))
		}))
	};
}

export async function usersView(): Promise<UserView[] | null> {
	const users = await soft(listShellUsers());
	if (!users) return null;
	// the key list came with the users: no second ssh.keys.list per user
	return users.map((u) => ({
		name: u.name,
		uid: u.uid,
		sudo: u.sudo,
		keys: u.keys,
		keyList: u.keyList,
		canRevoke: u.sudo && canRevokeSudo(users, u.name),
		canDelete: u.uid !== 0
	}));
}

/** Loads only what the tab shows; the overview needs all three status sources. */
export async function loadSecurity(tab: SecurityTab, q = ''): Promise<SecurityData> {
	const all = tab === 'overview';
	const [fw, ssh, f2b, users, open, vpn] = await Promise.all([
		all || tab === 'firewall' ? soft(pageFirewall.get()) : null,
		// the users tab writes the connect command of a key, with the port SSH really listens on
		all || tab === 'ssh' || tab === 'users' ? soft(sshConfig()) : null,
		all || tab === 'fail2ban' ? soft(pageFail2ban.get()) : null,
		tab === 'users' ? usersView() : null,
		all || tab === 'firewall' ? dockerOpen() : [],
		all ? vpnGuards() : undefined
	]);
	return {
		findings:
			all && fw && ssh && f2b
				? securityFindings(fw, ssh, f2b, open, vpn, !config.SESSION_SECURE)
				: [],
		firewall: fw && toFirewallView(fw, open),
		ssh: ssh && { ...ssh, undo: undoView(ssh.undo) },
		users,
		fail2ban: f2b && {
			...f2b,
			// the addresses go a page at a time, never the whole list
			jails: f2b.jails.map((j) => ({
				name: j.name,
				currentlyFailed: j.currentlyFailed,
				totalFailed: j.totalFailed,
				currentlyBanned: j.currentlyBanned,
				totalBanned: j.totalBanned
			})),
			bans: bansPage(f2b.jails, q, 0)
		}
	};
}
