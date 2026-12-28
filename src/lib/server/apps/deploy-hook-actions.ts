// Page actions of the "Automatic deploy" card, shared by the app and the static site pages.
import { signedIn } from '#lib/server/auth/signed-in.js';
import type { RequestEvent } from '@sveltejs/kit';
import { requireSudo } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/platform/audit.js';
import type { AppSource } from '#lib/server/apps/apps.js';
import type { DeployTarget } from '#lib/server/apps/deploy-jobs.js';
import {
	canInstallOnGitHub,
	disableHook,
	enableHook,
	getHookFor,
	hookPath,
	installOnGitHub,
	removeFromGitHub,
	rotateSecret,
	type HookResult
} from '#lib/server/apps/deploy-hooks.js';
import { headOf } from '#lib/server/apps/deploy-missed.js';
import { gitMessage } from '#lib/server/git/git-account-actions.js';
import * as m from '#lib/paraglide/messages.js';

/** What the card shows; the secret is never part of it. */
export type HookView = {
	enabled: boolean;
	url: string;
	/** The webhook was added to the GitHub repository by the panel. */
	onGitHub: boolean;
	/** The source was picked from a connected GitHub account, so the panel can add the webhook. */
	canGitHub: boolean;
	lastAt: string | null;
	lastResult: HookResult | null;
	lastCommit: string | null;
};

export function hookView(kind: DeployTarget, targetId: string, origin: string): HookView {
	const row = getHookFor(kind, targetId);
	return {
		enabled: row !== undefined,
		url: row ? origin + hookPath(row.id) : '',
		onGitHub: row?.githubHookId != null,
		canGitHub: canInstallOnGitHub(kind, targetId),
		lastAt: row?.lastAt ?? null,
		lastResult: (row?.lastResult as HookResult | null | undefined) ?? null,
		lastCommit: row?.lastCommit ?? null
	};
}

type Outcome =
	{ kind: string; ok: true; [key: string]: unknown } | { kind: string; ok: false; error: string };

/**
 * The four actions for one kind of target. `target` resolves the page's record (redirecting away
 * when it does not exist) and returns its id and deploy source.
 */
export function deployHookActions(
	kind: DeployTarget,
	target: (event: RequestEvent) => { id: string; source: AppSource | null }
) {
	const prefix = { app: 'apps', site: 'site', stack: 'image' }[kind];
	const actor = (event: RequestEvent) => signedIn(event).username;
	const log = (event: RequestEvent, action: string, id: string) =>
		audit(actor(event), `${prefix}.autodeploy.${action}`, id, undefined, event.getClientAddress());

	return {
		hookEnable: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id, source } = target(event);
			if (source?.kind !== 'git')
				return { kind: 'hookEnable', ok: false, error: m.autodeploy_no_git() };
			// asked before the hook is there: what is pushed from now on is newer than this
			const head = getHookFor(kind, id)
				? null
				: await headOf({ targetKind: kind, targetId: id }).catch(() => null);
			const { row, secret } = enableHook(kind, id, undefined, head);
			log(event, 'enable', id);
			return { kind: 'hookEnable', ok: true, url: event.url.origin + hookPath(row.id), secret };
		},
		hookDisable: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id, source } = target(event);
			try {
				await removeFromGitHub(kind, id, source);
			} catch (err) {
				return { kind: 'hookDisable', ok: false, error: gitMessage(err) };
			}
			disableHook(kind, id);
			log(event, 'disable', id);
			return { kind: 'hookDisable', ok: true };
		},
		hookRotate: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id } = target(event);
			const row = getHookFor(kind, id);
			if (!row) return { kind: 'hookRotate', ok: false, error: m.autodeploy_error_off() };
			const secret = rotateSecret(kind, id);
			// a webhook the panel added gets the new secret too, or its deliveries would be refused
			if (row.githubHookId !== null) {
				try {
					await installOnGitHub(kind, id, event.url.origin);
				} catch (err) {
					return { kind: 'hookRotate', ok: false, error: gitMessage(err) };
				}
			}
			log(event, 'rotate', id);
			return {
				kind: 'hookRotate',
				ok: true,
				url: event.url.origin + hookPath(row.id),
				secret,
				onGitHub: row.githubHookId !== null
			};
		},
		hookGitHub: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id } = target(event);
			if (!getHookFor(kind, id))
				return { kind: 'hookGitHub', ok: false, error: m.autodeploy_error_off() };
			try {
				await installOnGitHub(kind, id, event.url.origin);
			} catch (err) {
				return { kind: 'hookGitHub', ok: false, error: gitMessage(err) };
			}
			log(event, 'github', id);
			return { kind: 'hookGitHub', ok: true };
		}
	};
}
