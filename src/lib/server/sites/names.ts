// The names the server answers to: which belong to the panel, to mail and to a site, and which are taken.
import type { PanelSite } from '#lib/server/caddy/site-schema.js';
import { config } from '#lib/server/config.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { mailDomain } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { mailWeb, type WebAnswer } from '#lib/server/mail/web.js';
import { panelRouting, panelTwin } from '#lib/server/panel/panel-routing.js';
import { getSetting } from '#lib/server/settings.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { lookForCloudflare } from '#lib/server/sites/trusted-proxies.js';

/** The panel's own hostname and TLS mode, from ORIGIN; an IP origin has no domain. */
export function panelSite(
	origin: string | undefined = config.ORIGIN,
	port = config.PORT,
	socket = config.PANEL_SOCKET
): PanelSite {
	const at = { port, ...(socket ? { socket } : {}) };
	if (!origin) return { domain: null, ...at, tls: false };
	const u = new URL(origin);
	const isIp = /^[\d.]+$/.test(u.hostname) || u.hostname.includes(':');
	return {
		domain: isIp || u.hostname === 'localhost' ? null : u.hostname,
		...at,
		tls: u.protocol === 'https:',
		// the address it is opened at without a domain: over HTTPS the certificate is made for it
		...(isIp ? { address: u.hostname.replace(/^\[|\]$/g, '') } : {})
	};
}

/** The mail server's name and the pages of its domains; `on`: only while it is switched on. */
export function mailNames(
	db: Db = getDb(),
	on = false
): { mail: string; mailWeb: WebAnswer[] } | null {
	const s = getSetting('mail', db);
	if (!s || (on && !s.enabled)) return null;
	// a site of the owner's that has such a name already keeps it
	const taken = new Set(listSites(db).flatMap(parseDomains));
	return {
		mail: s.hostname,
		mailWeb: mailWeb(s, db.select().from(mailDomain).all()).filter((w) => !taken.has(w.host))
	};
}
const mailHosts = (db?: Db, on = false): string[] => {
	const n = mailNames(db, on);
	return n ? [n.mail, ...n.mailWeb.map((w) => w.host)] : [];
};

/** A domain may belong to one site only, and never to the panel. */
export function domainConflicts(
	domains: string[],
	rows: SiteRow[],
	exceptId?: string,
	panel: PanelSite = panelSite(),
	db?: Db
): string[] {
	const taken = new Map<string, string>();
	if (panel.domain) taken.set(panel.domain, 'panel');
	const twin =
		panel.twin === undefined ? panelTwin(panel.domain, panelRouting(db).canonical) : panel.twin;
	if (twin) taken.set(twin, 'panel');
	for (const name of mailHosts(db)) taken.set(name, 'mail');
	for (const r of rows) if (r.id !== exceptId) for (const d of parseDomains(r)) taken.set(d, r.id);
	return domains.filter((d) => taken.has(d));
}

export type Served = {
	domain: string;
	owner: 'panel' | 'mail' | 'site';
	/** The site's name; null for the panel and the mail server. */
	site: string | null;
	tls: boolean;
};
/**
 * Every name this server answers under, and whose it is. The certificates page had a list of its
 * own without the mail server: its certificates stood there as unused, and "delete unused" took
 * them while they were served.
 */
export function served(db: Db = getDb(), panel: PanelSite = panelSite()): Served[] {
	const twin = panelTwin(panel.domain, panelRouting(db).canonical);
	const of = (owner: Served['owner'], names: string[], tls = true, site: string | null = null) =>
		names.map((domain) => ({ domain, owner, site, tls }));
	return [
		...of(
			'panel',
			[panel.domain, twin].filter((d) => d !== null && d !== undefined),
			panel.tls
		),
		...of('mail', mailHosts(db, true)),
		...listSites(db)
			.filter((r) => r.enabled)
			.flatMap((r) => of('site', parseDomains(r), r.tls === 'auto', r.name))
	];
}
export const servedNames = (db: Db = getDb(), panel: PanelSite = panelSite()): string[] =>
	served(db, panel).map((s) => s.domain);

/** The same look for a caller that loads the configuration itself afterwards (a form action). */
export async function lookAtNames(db: Db = getDb()): Promise<void> {
	if (!fake()) await lookForCloudflare(servedNames(db), db);
}
