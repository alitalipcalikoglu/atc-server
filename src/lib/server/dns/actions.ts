// Form actions of Settings › DNS: connect an account after a check, change it, check it again, remove
// it. Every one needs sudo mode; the token never reaches the audit log or an answer.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { DNS_KINDS } from '#lib/dns-providers.js';
import {
	addDnsAccount,
	changeDnsAccount,
	DnsNameTaken,
	dnsAccounts,
	recheckDnsAccount,
	removeDnsAccount
} from './accounts.js';
import { DnsError } from './types.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'dns';
const name = z.string().trim().max(60).default('');
const token = z.string().trim().max(200);
const addForm = z.object({ name, kind: z.enum(DNS_KINDS), token: token.min(1) }).strict();
const changeForm = z
	.object({ id: z.string().min(1).max(80), name, token: token.default('') })
	.strict();
const oneForm = z.object({ id: z.string().min(1).max(80) }).strict();

/**
 * With a provider the panel gets the wildcard certificates and those of VPN-only sites, without one
 * Caddy is asked for the latter: the config says who, and nothing loaded it until a site was saved.
 * The token is stored either way.
 */
const whoGetsCerts = (): Promise<unknown> => applyCaddy().catch((err: unknown) => caddyLater(err));

/** A refused token and a name another account has are said at their field, in the words given. */
async function atField(
	event: RequestEvent,
	action: string,
	target: string,
	work: () => Promise<Record<string, unknown>>
): Promise<Outcome> {
	let field: 'token' | 'name' | null = null;
	const out = await guarded(event, AREA, action, target, () =>
		work().catch((err: unknown) => {
			if (err instanceof DnsNameTaken) field = 'name';
			else if (err instanceof DnsError) field = 'token';
			throw err;
		})
	);
	if (out.ok || !field) return out;
	return invalid(action, m.dns_error_refused(), { [field]: out.error });
}

export async function dnsAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, addForm);
	if (!p.data)
		return invalid('dnsAdd', m.error_form_invalid(), {
			...p.fieldErrors,
			token: m.dns_error_token()
		});
	const input = p.data;
	return atField(event, 'provider.save', input.name || input.kind, async () => {
		const { name, zones } = await addDnsAccount(input);
		await whoGetsCerts();
		return { name, zones };
	});
}

export async function dnsChangeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, changeForm);
	if (!p.data) return invalid('dnsChange', m.error_form_invalid(), p.fieldErrors);
	const { id, name, token } = p.data;
	return atField(event, 'provider.save', id, async () => {
		const got = await changeDnsAccount({ id, name, token: token || undefined });
		if (!got) throw new Error(m.dns_error_gone());
		await whoGetsCerts();
		return { name: got.name, zones: got.zones, token: token ? 'new' : 'kept' };
	});
}

const byId = async (event: RequestEvent, action: string) => {
	requireSudo(event);
	const p = await parseForm(event.request, oneForm);
	const account = p.data && dnsAccounts().find((a) => a.id === p.data.id);
	return account || invalid(action, m.dns_error_gone());
};

export async function dnsCheckAction(event: RequestEvent): Promise<Outcome> {
	const a = await byId(event, 'dnsCheck');
	if ('ok' in a) return a;
	return guarded(event, AREA, 'provider.check', a.name, async () => ({
		zones: (await recheckDnsAccount(a.id))?.zones ?? []
	}));
}

export async function dnsRemoveAction(event: RequestEvent): Promise<Outcome> {
	const a = await byId(event, 'dnsRemove');
	if ('ok' in a) return a;
	return guarded(event, AREA, 'provider.remove', a.name, async () => {
		removeDnsAccount(a.id);
		await whoGetsCerts();
	});
}
