// Form actions of Settings › DNS: store the provider token after a check, check it again, remove it.
// Every one needs sudo mode; the token never reaches the audit log or an answer.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/action-kit.js';
import { parseForm } from '#lib/server/forms.js';
import { recheck, removeToken, saveToken } from './provider.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'dns';
const tokenForm = z.object({ token: z.string().trim().min(1).max(200) }).strict();
const emptyForm = z.object({}).strict();

export async function dnsSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, tokenForm);
	if (!p.data) return invalid('dnsSave', m.error_form_invalid(), { token: m.dns_error_token() });
	const token = p.data.token;
	const out = await guarded(event, AREA, 'provider.save', 'cloudflare', async () => ({
		zones: (await saveToken(token)).zones
	}));
	// a refused token is a problem of the field, in the provider's own words
	return out.ok ? out : invalid('provider.save', m.dns_error_refused(), { token: out.error });
}

export async function dnsCheckAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, emptyForm);
	if (!p.data) return invalid('dnsCheck', m.error_form_invalid(), p.fieldErrors);
	return guarded(event, AREA, 'provider.check', 'cloudflare', async () => ({
		zones: (await recheck())?.zones ?? []
	}));
}

export async function dnsRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, emptyForm);
	if (!p.data) return invalid('dnsRemove', m.error_form_invalid(), p.fieldErrors);
	return guarded(event, AREA, 'provider.remove', 'cloudflare', () => removeToken());
}
