import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { siteDns } from '#lib/server/dns/records.js';
import { getSite } from '#lib/server/sites/sites.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import type { RequestHandler } from './$types';

/** What each of the site's domains points at at the DNS provider (asked when the card opens). */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getSite(event.params.id);
	if (!row) error(404, 'unknown site');
	return json((await siteDns(parseDomains(row))) satisfies Replies['sites/dns']);
};
