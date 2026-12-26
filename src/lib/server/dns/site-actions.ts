// Site page action: point one of the site's domains at this server at the DNS provider.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { getSite } from '#lib/server/sites/sites.js';
import { parseDomains } from '#lib/server/sites/site-rows.js';
import { pointAtServer } from './records.js';
import * as m from '#lib/paraglide/messages.js';

const form = z.object({ domain: z.string().trim().toLowerCase().max(253) }).strict();

export async function dnsPointAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, form);
	const row = getSite(event.params.id ?? '');
	// only the site's own names: the action is no way to change any record of the zone
	if (!p.data || !row || !parseDomains(row).includes(p.data.domain))
		return invalid('dnsPoint', m.sitedns_error_domain());
	const domain = p.data.domain;
	return guarded(
		event,
		'dns',
		'record.point',
		domain,
		async () => {
			const { address, record } = await pointAtServer(domain);
			return { address, type: record.type };
		},
		{ site: row.id }
	);
}
