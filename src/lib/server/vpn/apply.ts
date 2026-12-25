// Brings the server to what the panel holds: wg0 with the enabled devices, the private DNS names,
// the ports closed outside wg0. Called after every VPN change and, while rules exist, after every
// Caddy reload (a site or app change can move a guarded port).
import { errMessage } from '#lib/shared/error-message.js';
import { agentOr } from '#lib/server/agent/checked.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { inspectContainer, listContainers } from '#lib/server/docker.js';
import { containerRef } from '#lib/docker.js';
import { firewallStatus, firewallTurn } from '#lib/server/security.js';
import { listSites, panelSite, parseDomains } from '#lib/server/sites.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { vpnGuards, vpnNames } from './access.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { log } from '#lib/server/log.js';
import * as m from '#lib/paraglide/messages.js';
import {
	devicePsk,
	getVpn,
	listDevices,
	listRules,
	serverAddress,
	vpnPrivateKey,
	type VpnSettings
} from './store.js';

const standIn = () => import('./fake.js').then((f) => f.fakeVpnAgent);
export const vpnAgent = (): AgentLike => agentOr(standIn);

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
			containers: containers.map((c) => ({ name: c.name, ports: c.ports })),
			sshPorts
		})
	};
}

/**
 * Applies the VPN on the server; a VPN never set up is left alone. Applies run in turn with every
 * other firewall change, and each reads the state when its turn comes: an apply that started
 * earlier can never land last with the devices it read before a change.
 */
export function applyVpn(
	db: Db = getDb(),
	a: AgentLike = vpnAgent(),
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
		const r = await a.call('vpn.apply', await vpnState(vpn, db), {
			timeoutMs: 180_000,
			...(signal ? { signal } : {})
		});
		return r.active;
	});
}

/** Applies the VPN and asks the server whether it stands: rejects when a guard is not in place. */
export async function applyVpnChecked(db: Db = getDb(), a: AgentLike = vpnAgent()): Promise<void> {
	const active = await applyVpn(db, a);
	const vpn = getVpn(db);
	if (!vpn) return;
	if (vpn.enabled && !active) throw new Error(m.vpn_error_link_down());
	const s = await a.call('vpn.status', {});
	if (s.guardsKnown === false) throw new Error(m.vpn_error_guards_unknown());
	// the administrator may want it off; the ports are open all the same, and that is not "in place"
	if (s.firewallOff) throw new Error(m.vpn_error_guards_firewall_off());
	if (s.unguarded?.length)
		throw new Error(
			m.vpn_error_guards_missing({
				ports: s.unguarded.map((g) => `${g.port}/${g.proto}`).join(', ')
			})
		);
	if (s.shut?.length)
		throw new Error(
			m.vpn_error_guards_shut({ ports: s.shut.map((g) => `${g.port}/${g.proto}`).join(', ') })
		);
}

export const VPN_APPLY_JOB = 'vpn.apply';

/** Applies what the panel holds once more, without the stopped job's signal; reports, never throws. */
async function restorePrevious(
	db: Db,
	then: ((signal: AbortSignal) => Promise<unknown>) | undefined,
	emit: (line: string) => void
): Promise<void> {
	const signal = new AbortController().signal;
	try {
		await applyVpn(db, vpnAgent(), signal);
		await then?.(signal);
		emit('the previous state is applied');
	} catch (e) {
		// the next change and the apply at the next start try again
		log.error({ err: e }, 'vpn: the previous state could not be applied');
		emit(`the previous state could not be applied: ${errMessage(e)}`);
	}
}

/**
 * The VPN apply as a job the page can follow and stop (it may wait for other firewall work and take
 * minutes): `then` runs after it (Caddy), `undo` puts the change back when either fails.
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
				await applyVpn(db, vpnAgent(), signal);
				await then?.(signal);
			} catch (err) {
				if (undo) {
					// the server may hold half of the change (the firewall done, WireGuard not): what
					// the panel holds goes back first, then the server is brought back to it
					undo();
					emit('the change failed or was stopped: applying the previous state again');
					await restorePrevious(db, then, emit);
				}
				throw err;
			}
			emit('applied');
		},
		{ cancellable: true }
	);
}
