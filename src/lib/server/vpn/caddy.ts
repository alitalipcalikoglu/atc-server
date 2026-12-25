// What the Caddy config needs of the VPN: per site the addresses let in (null = public) and
// whether the panel certifies its names itself, and the same for the panel.
import type { Db, DbOrTx } from '#lib/server/db/index.js';
import { getDb } from '#lib/server/db/index.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { allowedAddresses, siteRule } from './access.js';
import { getVpn, listDevices, listRules } from './store.js';

export type SiteAccess = { vpn: string[] | null; ownCert: boolean };

/**
 * A lookup from site to its access. A VPN-only name may have no public DNS record, so Caddy could
 * not get its certificate: with a DNS provider connected the panel gets it (DNS challenge).
 */
export function siteAccess(
	db: DbOrTx = getDb()
): (site: { id: string; kind: string; appId: string | null }) => SiteAccess {
	const rules = listRules(db);
	if (!rules.length) return () => ({ vpn: null, ownCert: false });
	const vpn = getVpn(db);
	const devices = listDevices(db);
	const dns = dnsSettings(db) !== null;
	return (site) => {
		const rule = siteRule(site, rules);
		return rule
			? { vpn: allowedAddresses(rule, devices, vpn), ownCert: dns }
			: { vpn: null, ownCert: false };
	};
}

/** The panel's own access: null = public. */
export function panelAccess(db: Db = getDb()): string[] | null {
	const rule = listRules(db).find((r) => r.kind === 'panel');
	return rule ? allowedAddresses(rule, listDevices(db), getVpn(db)) : null;
}
