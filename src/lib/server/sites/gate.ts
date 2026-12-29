// A site that opens to the administrator alone: the site of an app whose first visitor could take it
// over. Caddy asks for a cookie that only the link here gives; one rule, so any site can have it.
import { randomBytes } from 'node:crypto';
import { type Db, getDb } from '#lib/server/db/index.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';
import { readSiteRules, saveSiteRules } from '#lib/server/sites/site-rules.js';
import { siteView } from '#lib/server/sites/sites.js';
import { EMPTY_RULES } from '#lib/server/caddy/site-schema.js';
import { gateLink, siteUrl } from '#lib/sites.js';

/** Closes a new site to everybody but the one who gets its link. */
export function closeNew(id: string, db: Db = getDb()): void {
	saveSiteRules(id, { ...EMPTY_RULES, gate: randomBytes(18).toString('base64url') }, db);
}

/** The link that lets a browser into the site; null: the site is open, or off. */
export function gateOf(row: SiteRow | null): string | null {
	const key = row && readSiteRules(row)?.gate;
	const url = row && siteUrl(siteView(row));
	return key && url ? gateLink(url, key) : null;
}
