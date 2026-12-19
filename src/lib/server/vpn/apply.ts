// Brings the server to what the panel holds: wg0 with the enabled devices, the private DNS names,
// the ports closed outside wg0. Called after every VPN change and, while rules exist, after every
// Caddy reload (a site or app change can move a guarded port).
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker.js';
import { firewallStatus, firewallTurn } from '#lib/server/security.js';
import { listSites, panelSite, parseDomains } from '#lib/server/sites.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { vpnGuards, vpnNames } from './access.js';
import { fakeVpnAgent } from './fake.js';
import {
	devicePsk,
	getVpn,
	listDevices,
	listRules,
	serverAddress,
	vpnPrivateKey,
	type VpnSettings
} from './store.js';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
export const vpnAgent = (): AgentLike => (fake() ? fakeVpnAgent : agent);

/** The full state for the agent; reads the containers and the SSH port only when a rule needs them. */
export async function vpnState(vpn: VpnSettings, db: Db = getDb()): Promise<OpParams<'vpn.apply'>> {
	const rules = listRules(db);
	const sites = listSites(db);
	const apps = db.select({ id: app.id, port: app.port }).from(app).all();
	const containerSites = sites.some((s) => s.kind === 'container');
	const containers =
		rules.length && containerSites ? await listContainers(true).catch(() => []) : [];
	const sshPort = rules.some((r) => r.kind === 'ssh')
		? ((await firewallStatus().catch(() => null))?.sshPort ?? 22)
		: 22;
	const siteRows = sites.map((s) => ({ ...s, domains: parseDomains(s) }));
	return {
		enabled: vpn.enabled,
		privateKey: vpnPrivateKey(vpn),
		address: serverAddress(vpn),
		subnet: vpn.subnet,
		port: vpn.port,
		peers: listDevices(db)
			.filter((d) => d.enabled)
			.map((d) => ({ publicKey: d.publicKey, presharedKey: devicePsk(d), address: d.address })),
		dns: { enabled: vpn.dns, names: vpnNames(siteRows, rules, panelSite().domain) },
		guards: vpnGuards({
			rules,
			sites: siteRows,
			apps,
			containers: containers.map((c) => ({ name: c.name, ports: c.ports })),
			sshPort
		})
	};
}

/**
 * Applies the VPN on the server; a VPN never set up is left alone. Applies run in turn with every
 * other firewall change, and each reads the state when its turn comes: an apply that started
 * earlier can never land last with the devices it read before a change.
 */
export function applyVpn(db: Db = getDb(), a: AgentLike = vpnAgent()): Promise<boolean> {
	return firewallTurn(async () => {
		const vpn = getVpn(db);
		if (!vpn) return false;
		const r = await a.call('vpn.apply', await vpnState(vpn, db), { timeoutMs: 180_000 });
		return r.active;
	});
}
