// Clears what Cloudflare's proxy keeps of a site: from the site's page, and after a deploy when the
// site asks for it. Caddy keeps no copies of its own, and a visitor's browser cannot be reached
// from here: the cache rules of the site (server/site-rules.ts) say how long that one keeps them.
import { eq } from 'drizzle-orm';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import { errMessage } from '#lib/shared/error-message.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { log } from '#lib/server/log.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import { getSite } from '#lib/server/sites/sites.js';
import { parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { currentProvider } from './accounts.js';
import { DnsError, zoneOf, type DnsZone } from './provider.js';
import * as m from '#lib/paraglide/messages.js';

/** Clears the names that are in a zone of the token; says which. Throws when there is none. */
export async function purgeSite(row: SiteRow, db: Db = getDb()): Promise<string[]> {
	const provider = currentProvider(db);
	if (!provider?.purge) throw new DnsError(m.sitecache_purge_no_provider());
	const zones = await provider.zones();
	const byZone = new Map<string, { zone: DnsZone; hosts: string[] }>();
	// a wildcard is no name the provider can clear, and clearing the whole zone would hit other sites
	for (const host of parseDomains(row).filter((d) => !d.startsWith('*.'))) {
		const zone = zoneOf(host, zones);
		if (!zone || provider.keepsCopies?.(zone) === false) continue;
		const known = byZone.get(zone.id) ?? { zone, hosts: [] };
		known.hosts.push(host);
		byZone.set(zone.id, known);
	}
	if (!byZone.size) throw new DnsError(m.sitecache_error_no_zone());
	for (const { zone, hosts } of byZone.values()) {
		try {
			await provider.purge(zone, hosts);
		} catch (err) {
			if (err instanceof DnsError)
				throw new DnsError(m.sitecache_error_refused({ error: err.message }));
			throw err;
		}
	}
	return [...byZone.values()].flatMap((z) => z.hosts);
}

export async function cachePurgeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({}).strict());
	const row = getSite(event.params.id ?? '');
	if (!parsed.data || !row) return invalid('cachePurge', m.sites_error_invalid());
	return guarded(event, 'sites', 'cache.purge', row.id, async () => ({
		domains: (await purgeSite(row)).join(', ')
	}));
}

/**
 * After a deploy that went live: the site itself, or every site that leads to the app. A refusal
 * does not make the deploy a failed one; it stands in the audit log.
 */
export async function purgeAfterDeploy(
	target: 'app' | 'site' | 'stack',
	id: string,
	db: Db = getDb()
): Promise<void> {
	const rows = db
		.select()
		.from(site)
		.where(
			target === 'site'
				? eq(site.id, id)
				: target === 'app'
					? eq(site.appId, id)
					: eq(site.container, `${id}/${id}`)
		)
		.all();
	for (const row of rows) {
		if (!row.enabled || !readSiteRules(row)?.purge) continue;
		try {
			const domains = await purgeSite(row, db);
			audit('system', 'sites.cache.purge', row.id, { domains, after: 'deploy' }, undefined, db);
		} catch (err) {
			log.warn({ err, site: row.id }, 'the cache was not cleared after the deploy');
			const error = errMessage(err);
			audit('system', 'sites.cache.purge.failed', row.id, { error }, undefined, db);
		}
	}
}
