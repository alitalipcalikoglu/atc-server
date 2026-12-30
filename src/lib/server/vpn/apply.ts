// Brings the server to what the panel holds: wg0 with the enabled devices, the private DNS names,
// the ports closed outside wg0. Called after every VPN change and, while rules exist, after every
// Caddy reload (a site or app change can move a guarded port).
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { eq } from 'drizzle-orm';
import { app } from '#lib/server/db/schema.js';
import { inspectContainer, listContainers } from '#lib/server/docker/docker.js';
import { containerRef } from '#lib/docker.js';
import { firewallStatus, firewallTurn } from '#lib/server/security/security.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import { panelSite } from '#lib/server/sites/names.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { setAsidePorts } from '#lib/server/host/host-ports.js';
import { vpnGuards, vpnNames } from './access.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { audit } from '#lib/server/platform/audit.js';
import * as m from '#lib/paraglide/messages.js';
import {
	devicePsk,
	forgetVpn,
	getVpn,
	listDevices,
	listRules,
	noteGuards,
	serverAddress,
	vpnPrivateKey,
	type VpnSettings
} from './store.js';

/**
 * The containers of container sites with the ports they open, under the reference the site keeps
 * (`<project>/<service>` for a compose service, whose containers it may be several of). A stopped one
 * lists none, so its configured bindings are read: it opens them when it starts, after a reboot too.
 */
export async function guardedContainers(
	sites: readonly { kind: string; container: string | null }[]
): Promise<{ name: string; ports: { host: number | null; proto: string }[] }[]> {
	const list = await listContainers(true);
	const wanted = new Set(
		sites.flatMap((s) => (s.kind === 'container' && s.container ? [s.container] : []))
	);
	const byRef = new Map<string, { host: number | null; proto: string }[]>();
	for (const c of list) {
		const ref = containerRef(c);
		if (!wanted.has(ref)) continue;
		const ports = c.state === 'running' ? c.ports : (await inspectContainer(c.id)).ports;
		byRef.set(ref, [...(byRef.get(ref) ?? []), ...ports]);
	}
	return [...byRef].map(([name, ports]) => ({ name, ports }));
}

/** The full state for the agent; reads the containers and the SSH port only when a rule needs them. */
export async function vpnState(vpn: VpnSettings, db: Db = getDb()): Promise<OpParams<'vpn.apply'>> {
	const rules = listRules(db);
	const devices = listDevices(db);
	const sites = listSites(db);
	const apps = db.select({ id: app.id, port: app.port }).from(app).all();
	const containerSites = sites.some((s) => s.kind === 'container');
	// a list Docker did not give fails the apply: an empty one would take the guards off
	const containers = rules.length && containerSites ? await guardedContainers(sites) : [];
	const sshPorts = rules.some((r) => r.kind === 'ssh') ? (await firewallStatus()).sshPorts : [];
	// ports nobody could read fail the apply too: guarding a guessed one would leave SSH open
	if (rules.some((r) => r.kind === 'ssh') && sshPorts.length === 0)
		throw new Error(m.vpn_error_ssh_port_unknown());
	const siteRows = sites.map((s) => ({ ...s, domains: parseDomains(s) }));
	return {
		enabled: vpn.enabled,
		privateKey: vpnPrivateKey(vpn),
		address: serverAddress(vpn),
		subnet: vpn.subnet,
		port: vpn.port,
		peers: devices
			.filter((d) => d.enabled)
			.map((d) => ({ publicKey: d.publicKey, presharedKey: devicePsk(d), address: d.address })),
		dns: { enabled: vpn.dns, names: vpnNames(siteRows, rules, panelSite().domain) },
		guards: vpnGuards({
			rules,
			devices,
			vpn,
			sites: siteRows,
			apps,
			setAside: setAsidePorts(),
			containers: containers.map((c) => ({ name: c.name, ports: c.ports })),
			sshPorts
		})
	};
}

/** The ports only the VPN may reach (`51000/tcp`); they stand open while the firewall is off. */
export async function vpnOnlyPorts(db: Db = getDb()): Promise<string[]> {
	const vpn = getVpn(db);
	if (!vpn || listRules(db).length === 0) return [];
	const { guards } = await vpnState(vpn, db);
	return [...new Set(guards.map((g) => `${g.port}/${g.proto}`))];
}

/**
 * Applies the VPN on the server; a VPN never set up is left alone. Applies run in turn with every
 * other firewall change, and each reads the state when its turn comes: an apply that started
 * earlier can never land last with the devices it read before a change.
 */
export function applyVpn(
	db: Db = getDb(),
	a: AgentLike = agent,
	signal?: AbortSignal
): Promise<boolean> {
	return firewallTurn(async () => {
		const vpn = getVpn(db);
		if (!vpn) {
			// none in the panel: what a first setup cut short left on the server goes too, so the
			// server holds no VPN, no firewall rule and no DNS for it
			const s = await a.call('vpn.status', {}, signal ? { signal } : {}).catch(() => null);
			if (s?.configured)
				await a.call('vpn.remove', {}, { timeoutMs: 120_000, ...(signal ? { signal } : {}) });
			return false;
		}
		const some = listRules(db).length > 0;
		if (some) noteGuards(true);
		const r = await a.call('vpn.apply', await vpnState(vpn, db), {
			timeoutMs: 180_000,
			...(signal ? { signal } : {})
		});
		if (!some) noteGuards(false);
		return r.active;
	});
}

/**
 * Takes the VPN off the server and out of the panel, in the same turn: an apply a site's save had
 * started set its firewall rules after the removal had cleared them, and a rule for SSH then closed
 * it to everybody. One that comes after finds no VPN.
 */
export const removeVpn = (db: Db = getDb(), a: AgentLike = agent): Promise<void> =>
	firewallTurn(async () => {
		await a.call('vpn.remove', {}, { timeoutMs: 120_000 });
		noteGuards(false);
		forgetVpn(db);
	});

/** What the server says is not as the rules want it, or cannot be told; null when they all stand. */
export function guardProblem(s: OpResult<'vpn.status'>): string | null {
	const ports = (list: readonly { port: number; proto: string }[]) => ({
		ports: list.map((g) => `${g.port}/${g.proto}`).join(', ')
	});
	const said = [
		// the administrator may want it off; the ports are open all the same, and that is not "in place"
		...(s.firewallOff
			? [m.vpn_error_guards_firewall_off()]
			: s.unguarded?.length
				? [m.vpn_error_guards_missing(ports(s.unguarded))]
				: []),
		...(s.shut?.length ? [m.vpn_error_guards_shut(ports(s.shut))] : []),
		...(s.guardsKnown === false ? [m.vpn_error_guards_unknown()] : [])
	];
	return said.length ? said.join(' ') : null;
}

/**
 * Applies the VPN and asks the server whether it stands: what does not is returned, for whoever made
 * the change to read (before: an apply that ended well was taken for rules in force).
 */
export async function applyVpnSaid(
	db: Db = getDb(),
	a: AgentLike = agent,
	signal?: AbortSignal
): Promise<string | null> {
	const active = await applyVpn(db, a, signal);
	const vpn = getVpn(db);
	if (!vpn) return null;
	if (vpn.enabled && !active) return m.vpn_error_link_down();
	try {
		return guardProblem(
			await a.call('vpn.status', {}, { timeoutMs: 20_000, ...(signal ? { signal } : {}) })
		);
	} catch (err) {
		signal?.throwIfAborted();
		log.warn({ err }, 'vpn: applied, and whether its guards stand could not be asked');
		return m.vpn_error_guards_unknown();
	}
}

/**
 * Before a stand-in starts on the port set aside for it, and after it went: that port is closed to
 * everyone the app's own is closed to. What keeps it from being so is returned; an app open to
 * everyone costs one look at the rules.
 */
export async function guardStandby(
	appId: string,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<string | null> {
	const vpn = getVpn(db);
	const own = db.select({ port: app.port }).from(app).where(eq(app.id, appId)).get()?.port;
	if (!vpn || own === undefined || listRules(db).length === 0) return null;
	try {
		// whichever rule closes the app's own port: one for the app, its site, or the port itself
		const { guards } = await vpnState(vpn, db);
		const closed = guards.some((g) => g.via === 'host' && g.proto === 'tcp' && g.port === own);
		return closed ? await applyVpnSaid(db, a) : null;
	} catch (e) {
		return errText(e);
	}
}

/**
 * The rules of the firewall are the server's, and somebody else can empty them (`ufw reset`, another
 * tool): ports meant for the VPN alone then stood open until the VPN was saved again. Where one does,
 * all of them are set again. A firewall that is off stays off: the findings tell of it.
 */
export async function repairGuards(db: Db = getDb(), a: AgentLike = agent): Promise<boolean> {
	if (!getVpn(db) || listRules(db).length === 0) return false;
	const s = await a.call('vpn.status', {}, { timeoutMs: 20_000 });
	const wrong = [...(s.unguarded ?? []), ...(s.shut ?? [])];
	if (s.firewallOff || !wrong.length) return false;
	const ports = [...new Set(wrong.map((g) => `${g.port}/${g.proto}`))];
	const problem = await applyVpnSaid(db, a);
	const detail = { ports, ...(problem ? { problem } : {}) };
	audit('system', `vpn.guards.repair${problem ? '.failed' : ''}`, 'vpn', detail, undefined, db);
	return problem === null;
}

/** The same for a caller that tries again until it stands. */
export async function applyVpnChecked(db: Db = getDb(), a: AgentLike = agent): Promise<void> {
	const problem = await applyVpnSaid(db, a);
	if (problem) throw new Error(problem);
}

/** `problem` as the `warning` of an action whose change is done. */
export const vpnWarning = (problem: string | null): { warning?: string } =>
	problem ? { warning: m.vpn_applied_warning({ problem }) } : {};

export const VPN_APPLY_JOB = 'vpn.apply';

/**
 * Applies what the panel holds once more, without the stopped job's signal; never throws. Returns
 * what is not as before the change, for the message of the change that failed.
 */
async function restorePrevious(
	db: Db,
	then: ((signal: AbortSignal) => Promise<unknown>) | undefined,
	emit: (line: string) => void
): Promise<string | null> {
	const signal = new AbortController().signal;
	try {
		const problem = await applyVpnSaid(db, agent, signal);
		await then?.(signal);
		emit('the previous state is applied');
		if (!problem) return null;
		log.warn({ problem }, 'vpn: the previous state is applied and does not stand');
		return m.vpn_undone_warning({ problem });
	} catch (e) {
		// the next change and the apply at the next start try again
		log.error({ err: e }, 'vpn: the previous state could not be applied');
		return m.vpn_undo_failed({ error: errText(e) });
	}
}

/**
 * The VPN apply as a job the page can follow and stop (it may wait for other firewall work and take
 * minutes): `then` runs after it (Caddy), `undo` puts the change back when either fails. Its result
 * holds a `warning` when the server does not have the guards in place, or cannot say.
 */
export function startVpnApply(
	db: Db = getDb(),
	{ then, undo }: { then?: (signal: AbortSignal) => Promise<unknown>; undo?: () => void } = {}
): Job {
	return startJob(
		VPN_APPLY_JOB,
		async (emit, signal) => {
			emit('applying the VPN devices and their firewall guards');
			try {
				const said = vpnWarning(await applyVpnSaid(db, agent, signal));
				await then?.(signal);
				emit('applied');
				if (said.warning) {
					log.warn({ warning: said.warning }, 'vpn: applied, and not all of it stands');
					emit(`!! ${said.warning}`);
				}
				return said;
			} catch (err) {
				if (undo) {
					// the server may hold half of the change (the firewall done, WireGuard not): what
					// the panel holds goes back first, then the server is brought back to it
					undo();
					emit('the change failed or was stopped: applying the previous state again');
					const left = await restorePrevious(db, then, emit);
					if (left) {
						emit(`!! ${left}`);
						throw new Error(`${errMessage(err)}. ${left}`, { cause: err });
					}
				}
				throw err;
			}
		},
		{ cancellable: true }
	);
}
