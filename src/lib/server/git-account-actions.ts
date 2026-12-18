// Form-action bodies of the "Git accounts" tab and the GitHub pieces of an app: add/check/remove an
// account, start a device flow, register an app's deploy key in its repository.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { appSource, listApps, type AppRow } from '#lib/server/apps.js';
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
import { GitHubError, TOKEN_RE } from '#lib/server/github.js';
import * as m from '#lib/paraglide/messages.js';

export type GitOutcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

/** The user-facing sentence for a GitHub failure. */
export function githubMessage(err: unknown): string {
	if (!(err instanceof GitHubError)) return err instanceof Error ? err.message : String(err);
	switch (err.code) {
		case 'unauthorized':
			return m.git_error_unauthorized();
		case 'forbidden':
			return m.git_error_forbidden({ message: err.message });
		case 'not_found':
			return m.git_error_not_found();
		case 'rate_limited':
			return m.git_error_rate_limited({ seconds: err.retryAfterSec ?? 60 });
		case 'validation':
			return m.git_error_validation({ message: err.message });
		case 'network':
			return m.git_error_network({ message: err.message });
		case 'client_id_unknown':
			return m.git_error_client_id_unknown();
		case 'device_flow_disabled':
			return m.git_error_device_flow_disabled();
		default:
			return m.git_error_other({ message: err.message });
	}
}

async function guarded(
	event: RequestEvent,
	kind: string,
	target: string,
	work: () => Promise<Record<string, unknown> | void> | void
): Promise<GitOutcome> {
	const actor = event.locals.user!.username;
	try {
		const extra = (await work()) ?? {};
		audit(actor, `git.${kind}`, target, undefined, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		const error = githubMessage(err);
		audit(actor, `git.${kind}.failed`, target, { error }, event.getClientAddress());
		return { kind, ok: false, error };
	}
}

const idSchema = z.string().min(1).max(64);
const clientIdSchema = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9._-]{8,80}$/);

export async function addGitAccountAction(event: RequestEvent): Promise<GitOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ token: z.string().trim().min(1).max(300) }).strict()
	);
	if (!parsed.data || !TOKEN_RE.test(parsed.data.token)) {
		const message = m.git_error_token_format();
		return { kind: 'add', ok: false, error: message, fieldErrors: { token: message } };
	}
	const token = parsed.data.token;
	return guarded(event, 'account.add', 'github', async () => {
		const row = await addGitAccount({ token, kind: 'pat' });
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
		const session = await startDeviceFlow(clientId);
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

/** Apps whose source was picked from this account (they deploy with its token). */
export const appsUsingAccount = (id: string): AppRow[] =>
	listApps().filter((a) => {
		const s = appSource(a);
		return s.kind === 'git' && s.accountId === id;
	});
/** How many apps each account is the source of, in one pass over the rows. */
export function countAppsByAccount(rows: readonly AppRow[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const a of rows) {
		const s = appSource(a);
		if (s.kind === 'git' && s.accountId)
			counts.set(s.accountId, (counts.get(s.accountId) ?? 0) + 1);
	}
	return counts;
}
