// Server › VPN: what the tab shows. The live state (link up, handshakes, traffic) comes from the
// agent; keys never leave the server.
import { getDb, type Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { firewallStatus } from '#lib/server/security.js';
import { getSetting } from '#lib/server/settings.js';
import { listSites, panelSite } from '#lib/server/sites.js';
import { inSubnet, VPN_CONNECTED_SECONDS } from '#lib/shared/vpn.js';
import type { VpnAccessView, VpnRuleView, VpnView } from '#lib/vpn.js';
import { vpnAgent } from './apply.js';
import { parsePortTarget } from './access.js';
import { getRule, getVpn, listDevices, listRules, ruleDevices, serverAddress } from './store.js';

export async function loadVpn(
	clientIp: string,
	db: Db = getDb(),
	now = Date.now()
): Promise<VpnView> {
	const vpn = getVpn(db);
	const [status, fw] = await Promise.all([
		vpnAgent()
			.call('vpn.status', {}, { timeoutMs: 20_000 })
			.catch(() => null),
		firewallStatus().catch(() => null)
	]);
	const peers = new Map((status?.peers ?? []).map((p) => [p.publicKey, p]));
	const sites = listSites(db);
	const apps = db.select({ id: app.id, name: app.name }).from(app).orderBy(app.name).all();
	const siteName = new Map(sites.map((s) => [s.id, s.name]));
	const appName = new Map(apps.map((a) => [a.id, a.name]));
	const ruleName = (kind: VpnRuleView['kind'], target: string): string =>
		kind === 'site'
			? (siteName.get(target) ?? target)
			: kind === 'app'
				? (appName.get(target) ?? target)
				: kind === 'port'
					? parsePortTarget(target)
						? target
						: ''
					: '';
	return {
		agentDown: status === null,
		installed: status?.installed ?? false,
		active: status?.active ?? false,
		dnsActive: status?.dnsActive ?? false,
		settings: vpn
			? {
					enabled: vpn.enabled,
					port: vpn.port,
					subnet: vpn.subnet,
					endpoint: vpn.endpoint,
					dns: vpn.dns,
					address: serverAddress(vpn),
					publicKey: vpn.publicKey
				}
			: null,
		suggestedEndpoint: getSetting('public_ip', db)?.ip ?? panelSite().domain ?? '',
		firewallActive: fw?.active ?? false,
		devices: listDevices(db).map((d) => {
			const p = peers.get(d.publicKey);
			const at = p?.latestHandshake ? p.latestHandshake * 1000 : 0;
			return {
				id: d.id,
				name: d.name,
				address: d.address,
				enabled: d.enabled,
				connected: d.enabled && at > 0 && now - at < VPN_CONNECTED_SECONDS * 1000,
				lastHandshake: at ? new Date(at).toISOString() : null,
				endpoint: p?.endpoint ?? null,
				rx: p?.rx ?? 0,
				tx: p?.tx ?? 0
			};
		}),
		rules: listRules(db).map((r) => ({
			id: r.id,
			kind: r.kind,
			target: r.target,
			name: ruleName(r.kind, r.target),
			devices: ruleDevices(r)
		})),
		targets: {
			sites: sites
				.map((s) => ({ id: s.id, name: s.name }))
				.sort((a, b) => a.name.localeCompare(b.name)),
			apps
		},
		viaVpn: vpn ? inSubnet(clientIp, vpn.subnet) : false
	};
}

/**
 * The VPN card of a site (`appId` = the app it serves) or an app. Without a set-up VPN it asks
 * nothing of the agent.
 */
export async function vpnAccess(
	kind: 'site' | 'app',
	target: { id: string; name: string; appId?: string | null },
	db: Db = getDb()
): Promise<VpnAccessView> {
	const vpn = getVpn(db);
	const fw = vpn ? await firewallStatus().catch(() => null) : null;
	const own = getRule(kind, target.id, db);
	const appRule = kind === 'site' && target.appId ? getRule('app', target.appId, db) : undefined;
	return {
		kind,
		target: target.id,
		name: target.name,
		ready: Boolean(vpn),
		firewallActive: fw?.active ?? false,
		devices: vpn
			? listDevices(db).map((d) => ({ id: d.id, name: d.name, address: d.address }))
			: [],
		rule: own ? { devices: ruleDevices(own) } : null,
		inheritedFrom:
			!own && appRule && target.appId
				? (db.select({ name: app.name }).from(app).where(eq(app.id, target.appId)).get()?.name ??
					null)
				: null
	};
}
