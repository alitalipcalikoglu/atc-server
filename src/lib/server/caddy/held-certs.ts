// The certificates of sites that are switched off. Such a site answers 503, over HTTPS too while a
// certificate of it is still good: Caddy used to drop the name altogether, and a visitor got a
// connection error that reads like a broken server. No first one is ordered for
// it; Caddy goes on renewing the one it has as long as the name still leads here.
import type { agent } from '#lib/server/agent/client.js';
import { type Db, type DbOrTx, getDb } from '#lib/server/db/index.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import { log } from '#lib/server/log.js';

/** The HTTPS names of the sites that are off. */
export const offNames = (db: DbOrTx = getDb()): string[] =>
	listSites(db).flatMap((s) => (!s.enabled && s.tls === 'auto' ? parseDomains(s) : []));

/** Caddy's own authority signs for the address of the panel, not for a site. */
const OWN_AUTHORITY = 'local/';

/** Asks which of them Caddy still holds a certificate for; before a config is made. */
export async function lookForHeldCerts(db: Db, a: Pick<typeof agent, 'call'>): Promise<void> {
	const names = new Set(offNames(db));
	if (names.size === 0) {
		if (getSetting('held_certs', db)) deleteSetting('held_certs', db);
		return;
	}
	try {
		const { certs } = await a.call('caddy.certs', {}, { timeoutMs: 8_000 });
		const held: Record<string, string> = {};
		for (const c of certs)
			if (names.has(c.domain) && !c.id.startsWith(OWN_AUTHORITY))
				if (!(held[c.domain] > c.notAfter)) held[c.domain] = c.notAfter;
		setSetting('held_certs', held, db);
	} catch (err) {
		// what was known of them stays
		log.warn({ err }, 'the certificates Caddy holds could not be read');
	}
}

/** Whether Caddy holds a certificate for the name of a site that is off, and it is still good. */
export function heldFor(db: DbOrTx = getDb(), now = new Date()): (domain: string) => boolean {
	const held = getSetting('held_certs', db) ?? {};
	return (domain) => Date.parse(held[domain] ?? '') > now.getTime();
}
