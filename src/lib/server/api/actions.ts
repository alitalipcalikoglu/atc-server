// Settings › API keys: make a key (its token is shown once) and revoke one. Audited without tokens.
import { tellAccountChange } from '#lib/server/auth/account-notices.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { API_EXPIRY_DAYS, API_SECTIONS, READ_ONLY_SECTIONS, type ApiScope } from '#lib/api.js';
import * as m from '#lib/paraglide/messages.js';
import {
	API_KEY_MAX,
	createApiKey,
	getApiKey,
	listApiKeys,
	parseAllow,
	revokeApiKey
} from './keys.js';

const AREA = 'api';
const ALLOW_MAX = 20;

const level = z.enum(['none', 'read', 'write']);
const createForm = z
	.object({
		name: z
			.string()
			.trim()
			.regex(/^[\p{L}\p{N} ._-]{1,40}$/u),
		expires: z.enum(API_EXPIRY_DAYS),
		allowIps: z.string().max(4000).default(''),
		...Object.fromEntries(API_SECTIONS.map((s) => [`scope_${s}`, level.default('none')]))
	})
	.strict();

export async function apiKeyCreateAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, createForm);
	if (!p.data) {
		const fieldErrors = { ...p.fieldErrors };
		if (fieldErrors.name) fieldErrors.name = m.api_error_name();
		return invalid('apiKeyCreate', m.error_form_invalid(), fieldErrors);
	}
	const data = p.data as z.infer<typeof createForm> & Record<string, string>;
	const scopes: ApiScope[] = [];
	for (const s of API_SECTIONS) {
		const l = data[`scope_${s}`];
		if (l === 'read') scopes.push(`${s}:read`);
		if (l === 'write' && !READ_ONLY_SECTIONS.includes(s)) scopes.push(`${s}:write`);
	}
	if (scopes.length === 0) return invalid('apiKeyCreate', m.api_error_no_scope());
	const lines = data.allowIps
		.split(/[\n,]/)
		.map((l) => l.trim())
		.filter(Boolean);
	const bad = lines.find((l) => !parseAllow(l));
	if (bad)
		return invalid('apiKeyCreate', m.api_error_ip({ value: bad }), {
			allowIps: m.api_error_ip({ value: bad })
		});
	if (lines.length > ALLOW_MAX)
		return invalid('apiKeyCreate', m.api_error_ip_count({ max: ALLOW_MAX }), {
			allowIps: m.api_error_ip_count({ max: ALLOW_MAX })
		});
	const keys = listApiKeys();
	if (keys.length >= API_KEY_MAX)
		return invalid('apiKeyCreate', m.api_error_max({ max: API_KEY_MAX }));
	if (keys.some((k) => k.name === data.name))
		return invalid('apiKeyCreate', m.api_error_name_taken(), { name: m.api_error_name_taken() });
	const expiresAt =
		data.expires === 'never'
			? null
			: new Date(Date.now() + Number(data.expires) * 86_400_000).toISOString();
	const createdBy = signedIn(event).id;
	return guarded(
		event,
		AREA,
		'key.create',
		data.name,
		() => {
			const { row, token } = createApiKey({
				name: data.name,
				scopes,
				allowIps: lines.length ? lines : null,
				expiresAt,
				createdBy
			});
			tellAccountChange('apiKey', signedIn(event).username, event.getClientAddress(), row.name);
			return { token, name: row.name };
		},
		{ scopes, expiresAt, allowIps: lines.length }
	);
}

export async function apiKeyRevokeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id: z.string().uuid() }).strict());
	const key = p.data && getApiKey(p.data.id);
	if (!key) return invalid('apiKeyRevoke', m.api_error_gone());
	return guarded(event, AREA, 'key.revoke', key.name, () => {
		revokeApiKey(key.id);
		return { name: key.name };
	});
}
