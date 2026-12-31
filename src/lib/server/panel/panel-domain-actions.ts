// The address of the panel itself.
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { needNameHere, PanelNameError } from '#lib/server/panel/panel-dns.js';
import { panelDomainInput, setPanelDomain } from '#lib/server/panel/panel-domain.js';
import { panelRouting } from '#lib/server/panel/panel-routing.js';
import { auditBy } from '#lib/server/platform/action-kit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { SiteError } from '#lib/server/sites/sites.js';
import { errMessage } from '#lib/shared/error-message.js';
import { CANONICAL_CHOICES } from '#lib/site-rules.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

export type PanelOutcome =
	| { kind: 'panel'; ok: true; origin: string; changed: boolean; saved: boolean }
	| {
			kind: 'panel';
			ok: false;
			error: string;
			fieldErrors?: Record<string, string>;
			/** The name does not lead here: the form offers to change the address all the same. */
			nameElsewhere?: boolean;
	  };

/** Changes the panel's own address; the restart follows ~1.5 s later, so the page shows a countdown. */
export async function panelDomainAction(event: RequestEvent): Promise<PanelOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				domain: z.string().trim().max(253),
				tls: z.enum(['0', '1']),
				// shown with HTTPS only: without it the saved choice stays
				https: z.enum(['0', '1']).optional(),
				// shown with a domain only: without it the saved choice stays
				canonical: z.enum(CANONICAL_CHOICES).optional(),
				anyway: z.enum(['0', '1']).optional()
			})
			.strict()
	);
	if (!parsed.data) return { kind: 'panel', ok: false, error: m.sites_error_invalid() };
	const input = panelDomainInput.safeParse({
		domain: parsed.data.domain.toLowerCase(),
		tls: parsed.data.tls === '1',
		https: parsed.data.https ? parsed.data.https === '1' : panelRouting().https,
		canonical: parsed.data.canonical ?? panelRouting().canonical
	});
	if (!input.success) {
		const message = m.sites_panel_error_domain();
		return { kind: 'panel', ok: false, error: message, fieldErrors: { domain: message } };
	}
	try {
		const r = await setPanelDomain(input.data, {
			host: event.request.headers.get('host'),
			...(parsed.data.anyway === '1' ? {} : { leadsHere: needNameHere })
		});
		auditBy(event, 'sites.panel_domain', input.data.domain || '-', {
			tls: input.data.tls,
			https: input.data.https,
			canonical: input.data.canonical
		});
		return { kind: 'panel', ok: true, ...r };
	} catch (err) {
		if (err instanceof PanelNameError)
			return {
				kind: 'panel',
				ok: false,
				error: err.message,
				fieldErrors: { domain: m.panel_domain_check() },
				nameElsewhere: true
			};
		auditBy(event, 'sites.panel_domain.failed', input.data.domain || '-', {
			error: errMessage(err)
		});
		if (err instanceof SiteError) {
			const message = m.sites_panel_error_conflict();
			return { kind: 'panel', ok: false, error: message, fieldErrors: { domain: message } };
		}
		return { kind: 'panel', ok: false, error: m.sites_error_caddy({ error: errText(err) }) };
	}
}
