// The form actions of the Servers page. A server is saved only after it answered: a wrong address or
// a key that is too narrow is said in the form, not by an alert three minutes later.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { API_TOKEN_PREFIX } from '#lib/api.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { renderText } from '#lib/server/notify/text.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { PART_ACTIONS, PART_KINDS, SERVERS_MAX, UPDATE_AT_ONCE } from '#lib/servers.js';
import { actOnPart } from './parts.js';
import { updateServers } from './rollout.js';
import { askServer, ServerProblem, type Answer } from './ask.js';
import {
	addServer,
	changeServer,
	checkServer,
	getServer,
	keyOf,
	listServers,
	mustFit,
	NotListed,
	removeServer,
	type ServerRow
} from './servers.js';

type Said = Record<string, unknown> | void;
export const AREA = 'servers';
const token = z
	.string()
	.trim()
	.max(200)
	.regex(new RegExp(`^${API_TOKEN_PREFIX}[A-Za-z0-9_-]+$`));
const input = z
	.object({
		id: z.string().uuid().optional(),
		name: z.string().trim().min(1).max(60),
		group: z.string().trim().max(40).default(''),
		url: z.string().trim().min(1).max(300),
		// left empty when a server is changed: the stored one stays
		key: token.or(z.literal('')).default(''),
		insecure: z.literal('1').optional()
	})
	.strict();

/** The origin of what was typed or pasted (`https://host/login` too); null: no web address. */
export function originOf(text: string): URL | null {
	const url = URL.parse(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
	if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
		return null;
	return new URL(url.origin);
}

/** `NotListed` as the form says it. */
export const notListed = (kind: string, e: NotListed): Outcome =>
	e.field
		? invalid(kind, m.error_form_invalid(), { [e.field]: e.message })
		: invalid(kind, e.message);
/** Whether the list has a place for this name; null: it has. */
export function noPlace(kind: string, name: string, except?: string): Outcome | null {
	try {
		mustFit({ name }, except);
		return null;
	} catch (e) {
		if (e instanceof NotListed) return notListed(kind, e);
		throw e;
	}
}

export async function serverSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'save';
	const { data, fieldErrors } = await parseForm(event.request, input);
	const bad = (field: string, error: string) =>
		invalid(kind, m.error_form_invalid(), { [field]: error });
	if (!data)
		return invalid(kind, m.error_form_invalid(), {
			...fieldErrors,
			...(fieldErrors.key && { key: m.servers_error_key() })
		});
	const row = data.id ? getServer(data.id) : undefined;
	if (data.id && !row) return invalid(kind, m.servers_error_gone());
	const full = noPlace(kind, data.name, row?.id);
	if (full) return full;
	const url = originOf(data.url);
	if (!url) return bad('url', m.servers_error_url());
	if (url.protocol === 'http:' && !data.insecure) return bad('url', m.servers_error_http());
	// the stored key goes only where it was meant to go: who changes the address gives it again
	if (!data.key && row?.url !== url.origin) return bad('key', m.servers_error_key_again());

	const refused = { reason: null as Outcome | null };
	const out = await guarded(
		event,
		AREA,
		row ? 'update' : 'create',
		data.name,
		async () => {
			const key = data.key || (row ? keyOf(row) : '');
			let answer: Answer;
			try {
				answer = await askServer(url.origin, key);
			} catch (e) {
				if (!(e instanceof ServerProblem)) throw e;
				refused.reason = bad(e.kind === 'refused' ? 'key' : 'url', renderText(e.reason));
				throw e;
			}
			// the stored key was for the machine of before, not for this one
			if (row?.machine && !data.key && answer.figures.id !== row.machine) {
				refused.reason = bad('key', m.servers_error_other_machine());
				throw new Error(m.servers_error_other_machine());
			}
			const saved = { name: data.name, group: data.group, url: url.origin, key };
			try {
				if (row) changeServer(row, saved, answer);
				else addServer(saved, answer);
			} catch (e) {
				if (e instanceof NotListed) refused.reason = notListed(kind, e);
				throw e;
			}
			return { name: data.name };
		},
		{ url: url.origin }
	);
	return refused.reason ?? { ...out, kind };
}

/** An action on one server of the list. */
export const withServer =
	(kind: string, work: (row: ServerRow) => Promise<Said> | Said) =>
	async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const { data } = await parseForm(event.request, z.object({ id: z.string().uuid() }).strict());
		const row = data && getServer(data.id);
		if (!row) return invalid(kind, m.servers_error_gone());
		return guarded(event, AREA, kind, row.name, async () => {
			const said = await work(row);
			return { name: row.name, ...said };
		});
	};

export const serverRemoveAction = withServer('remove', (row) => removeServer(row));
export const serverCheckAction = withServer('check', (row) => checkServer(row));

/** The chosen servers, in the order of the list. */
const rolloutForm = z
	.object({
		servers: z
			.string()
			.transform((s) => s.split(',').filter(Boolean))
			.pipe(z.array(z.string().uuid()).min(1).max(SERVERS_MAX)),
		atOnce: z.coerce.number().int().min(UPDATE_AT_ONCE.min).max(UPDATE_AT_ONCE.max)
	})
	.strict();

export async function serverUpdateAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'rollout';
	const { data } = await parseForm(event.request, rolloutForm);
	if (!data) return invalid(kind, m.servers_update_none());
	const rows = listServers().filter((r) => data.servers.includes(r.id));
	if (!rows.length) return invalid(kind, m.servers_error_gone());
	return startAudited(
		event,
		AREA,
		kind,
		rows.map((r) => r.name).join(', '),
		() =>
			updateServers(
				rows.map((r) => r.id),
				data.atOnce
			),
		m.servers_update_busy(),
		{ atOnce: data.atOnce }
	);
}

const partForm = z
	.object({
		id: z.string().uuid(),
		kind: z.enum(PART_KINDS),
		part: z.string().min(1).max(256),
		action: z.enum(PART_ACTIONS)
	})
	.strict();

export async function serverPartAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const { data } = await parseForm(event.request, partForm);
	const row = data && getServer(data.id);
	if (!row) return invalid('part', m.servers_error_gone());
	const { kind, part, action } = data;
	return guarded(
		event,
		AREA,
		'part',
		`${row.name}: ${part}`,
		async () => {
			// what answers there now may be another machine than the one this was chosen on
			if (row.state === 'changed') throw new Error(m.servers_error_other_machine());
			await actOnPart(row, kind, part, action);
			return { name: part };
		},
		{ kind, action }
	);
}
