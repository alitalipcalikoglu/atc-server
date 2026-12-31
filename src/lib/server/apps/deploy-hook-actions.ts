// Page actions of the "Automatic deploy" card, shared by the app and the static site pages.
import type { RequestEvent } from '@sveltejs/kit';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import type { AppSource } from '#lib/server/apps/source.js';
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

/**
 * The four actions for one kind of target. `target` resolves the page's record (redirecting away
 * when it does not exist) and returns its id and deploy source.
 */
export function deployHookActions(
	kind: DeployTarget,
	target: (event: RequestEvent) => { id: string; source: AppSource | null }
) {
	const prefix = { app: 'apps', site: 'site', stack: 'image' }[kind];
	const run = <T>(event: RequestEvent, as: string, log: string, id: string, work: () => T) =>
		guarded(event, `${prefix}.autodeploy`, { log, as }, id, work, undefined, (err) => ({
			error: gitMessage(err)
		}));

	return {
		hookEnable: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id, source } = target(event);
			if (source?.kind !== 'git') return invalid('hookEnable', m.autodeploy_no_git());
			return run(event, 'hookEnable', 'enable', id, async () => {
				// asked before the hook is there: what is pushed from now on is newer than this
				const head = getHookFor(kind, id)
					? null
					: await headOf({ targetKind: kind, targetId: id }).catch(() => null);
				const { row, secret } = enableHook(kind, id, undefined, head);
				return { url: event.url.origin + hookPath(row.id), secret };
			});
		},
		hookDisable: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id, source } = target(event);
			return run(event, 'hookDisable', 'disable', id, async () => {
				await removeFromGitHub(kind, id, source);
				disableHook(kind, id);
			});
		},
		hookRotate: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id } = target(event);
			const row = getHookFor(kind, id);
			if (!row) return invalid('hookRotate', m.autodeploy_error_off());
			return run(event, 'hookRotate', 'rotate', id, async () => {
				const secret = rotateSecret(kind, id);
				const onGitHub = row.githubHookId !== null;
				// a webhook the panel added gets the new secret too, or its deliveries would be refused
				if (onGitHub) await installOnGitHub(kind, id, event.url.origin);
				return { url: event.url.origin + hookPath(row.id), secret, onGitHub };
			});
		},
		hookGitHub: async (event: RequestEvent): Promise<Outcome> => {
			requireSudo(event);
			const { id } = target(event);
			if (!getHookFor(kind, id)) return invalid('hookGitHub', m.autodeploy_error_off());
			return run(event, 'hookGitHub', 'github', id, () =>
				installOnGitHub(kind, id, event.url.origin).then(() => undefined)
			);
		}
	};
}
