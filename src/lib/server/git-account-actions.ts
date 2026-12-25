// Form-action bodies of the "Git accounts" tab and the GitHub pieces of an app: add/check/remove an
// account, start a device flow, register an app's deploy key in its repository.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { type AppSource } from '#lib/server/apps.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/forms.js';
import {
	addGitAccount,
	recheckGitAccount,
	removeGitAccount,
	startDeviceFlow,
	summarizeAccount
} from '#lib/server/git-accounts.js';
import { GitHostError, TOKEN_RE } from '#lib/server/github.js';
import { GIT_PROVIDERS } from '#lib/git-accounts.js';
import * as m from '#lib/paraglide/messages.js';

export type GitOutcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

/** The user-facing sentence for a GitHub failure. */
export function gitMessage(err: unknown): string {
	if (!(err instanceof GitHostError)) return errMessage(err);
	switch (err.code) {
		case 'unauthorized':
			return m.git_error_unauthorized();
		case 'forbidden':
			return m.git_error_forbidden({ host: err.host, message: err.message });
		case 'not_found':
			return m.git_error_not_found();
		case 'rate_limited':
			return m.git_error_rate_limited({ host: err.host, seconds: err.retryAfterSec ?? 60 });
		case 'validation':
			return m.git_error_validation({ host: err.host, message: err.message });
		case 'network':
			return m.git_error_network({ host: err.host, message: err.message });
		case 'client_id_unknown':
			return m.git_error_client_id_unknown();
		case 'device_flow_disabled':
			return m.git_error_device_flow_disabled();
		default:
			return m.git_error_other({ host: err.host, message: err.message });
	}
}

async function guarded(
	event: RequestEvent,
	kind: string,
	target: string,
	work: () => Promise<Record<string, unknown> | void> | void
): Promise<GitOutcome> {
	const actor = signedIn(event).username;
	try {
		const extra = (await work()) ?? {};
		audit(actor, `git.${kind}`, target, undefined, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		const error = gitMessage(err);
		audit(actor, `git.${kind}.failed`, target, { error }, event.getClientAddress());
		return { kind, ok: false, error };
	}
}

const idSchema = z.string().min(1).max(64);
const clientIdSchema = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9._-]{8,80}$/);

/** Address of a Git server as the rows keep it: https, no user, query or slash at the end. */
export const baseUrlField = z
	.string()
	.trim()
	.max(300)
	.regex(/^https:\/\/[A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?(:\d{1,5})?(\/[\w.-]+)*\/*$/)
	.transform((v) => v.replace(/\/+$/, ''))
	.refine((v) => URL.canParse(v) && !/\/\.{1,2}(\/|$)/.test(v))
	.transform((v) => new URL(v).href.replace(/\/+$/, ''));
const accountSchema = z
	.object({
		provider: z.enum(GIT_PROVIDERS).default('github'),
		baseUrl: baseUrlField.optional(),
		token: z
			.string()
			.trim()
			.min(8)
			.max(300)
			.regex(/^[\x21-\x7e]+$/)
	})
	.strict();

export async function addGitAccountAction(event: RequestEvent): Promise<GitOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, accountSchema);
	if (!parsed.data) {
		const fieldErrors: Record<string, string> = {};
		if (parsed.fieldErrors.baseUrl) fieldErrors.baseUrl = m.git_error_base_url();
		if (parsed.fieldErrors.token) fieldErrors.token = m.git_error_token_other();
		return {
			kind: 'add',
			ok: false,
			error: Object.values(fieldErrors)[0] ?? m.apps_error_invalid(),
			fieldErrors
		};
	}
	const { token, provider } = parsed.data;
	if (provider === 'github' && !TOKEN_RE.test(token)) {
		const message = m.git_error_token_format();
		return { kind: 'add', ok: false, error: message, fieldErrors: { token: message } };
	}
	const baseUrl = provider === 'github' ? undefined : (parsed.data.baseUrl ?? '');
	if (baseUrl === '') {
		const message = m.git_error_base_url();
		return { kind: 'add', ok: false, error: message, fieldErrors: { baseUrl: message } };
	}
	return guarded(event, 'account.add', provider, async () => {
		const row = await addGitAccount({ token, kind: 'pat', provider, baseUrl });
		return { account: summarizeAccount(row) };
	});
}

export async function deviceStartAction(event: RequestEvent): Promise<GitOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ clientId: clientIdSchema }).strict());
	if (!parsed.data) {
		const message = m.git_error_client_id();
		return { kind: 'device', ok: false, error: message, fieldErrors: { clientId: message } };
	}
	const { clientId } = parsed.data;
	return guarded(event, 'account.device', clientId, async () => {
		const session = await startDeviceFlow(clientId, undefined, {
			actor: signedIn(event).username,
			ip: event.getClientAddress()
		});
		return { session };
	});
}

export async function recheckGitAccountAction(event: RequestEvent): Promise<GitOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return { kind: 'recheck', ok: false, error: m.apps_error_invalid() };
	const { id } = parsed.data;
	return guarded(event, 'account.recheck', id, async () => {
		const row = await recheckGitAccount(id);
		return { account: summarizeAccount(row) };
	});
}

export async function removeGitAccountAction(event: RequestEvent): Promise<GitOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return { kind: 'remove', ok: false, error: m.apps_error_invalid() };
	const { id } = parsed.data;
	return guarded(event, 'account.remove', id, () => {
		removeGitAccount(id);
	});
}

/** How many apps and sites each account is the source of, in one pass over the rows. */
export function countByAccount(sources: readonly (AppSource | null)[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const s of sources)
		if (s?.kind === 'git' && s.accountId)
			counts.set(s.accountId, (counts.get(s.accountId) ?? 0) + 1);
	return counts;
}
