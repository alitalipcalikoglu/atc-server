import { signedIn } from '#lib/server/auth/signed-in.js';
import { errText } from '#lib/server/error-text.js';
import { redirect } from '@sveltejs/kit';
import { vpnAccess } from '#lib/server/vpn/view.js';
import { z } from 'zod';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { listApps, listDeploySummaries } from '#lib/server/apps.js';
import { startDeploy } from '#lib/server/deploy-jobs.js';
import { parseForm } from '#lib/server/forms.js';
import { JobConflictError } from '#lib/server/jobs.js';
import {
	currentSiteRelease,
	ensureSiteDeployKey,
	setSiteSource,
	siteDir,
	siteSource
} from '#lib/server/site-deploy.js';
import { deleteSiteAction, updateSiteAction } from '#lib/server/site-actions.js';
import { containerTargets } from '#lib/server/container-sites.js';
import { getSite, siteView } from '#lib/server/sites.js';
import { dnsPointAction } from '#lib/server/dns/site-actions.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import { deployHookActions, hookView } from '#lib/server/deploy-hook-actions.js';
import { rulesView } from '#lib/server/site-rules.js';
import { siteRulesActions } from '#lib/server/site-rules-actions.js';
import { agent } from '#lib/server/agent/client.js';
import { leaveRepository } from '#lib/server/deploy-hooks.js';
import { removeMirror, siteMirrorId } from '#lib/server/git-access.js';
import {
	accountOptions,
	folderField,
	readSource,
	replaceSource,
	sourceForm,
	sourceView
} from '#lib/server/source-input.js';
import type { Actions, PageServerLoad } from './$types';
import type { FailureReason } from '#lib/server/failure.js';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['deploy', 'releases', 'access', 'settings'] as const;
/** Only a static site has deploys and releases; every site has access rules and settings. */
const tabsFor = (kind: string): readonly (typeof TABS)[number][] =>
	kind === 'static' ? TABS : ['access', 'settings'];

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.site);
	requireSudo(event);
	const row = getSite(event.params.id);
	// an unknown id: back to the list (also after a delete)
	if (!row) redirect(303, localizeHref('/sites'));
	const tabs = tabsFor(row.kind);
	const asked = event.url.searchParams.get('tab');
	const tab = tabs.find((t) => t === asked) ?? tabs[0];
	const source = siteSource(row);
	// only the settings tab offers the app picker
	const apps = tab === 'settings' ? listApps().map((a) => ({ id: a.id, name: a.name })) : [];
	return {
		tab,
		tabs,
		rules: tab === 'access' ? rulesView(row) : null,
		vpn:
			tab === 'access'
				? await vpnAccess('site', {
						id: row.id,
						name: row.name,
						appId: row.kind === 'app' ? row.appId : null
					})
				: null,
		apps,
		appIds: tab === 'access' ? listApps().map((a) => a.id) : [],
		site: siteView(row),
		targets: tab === 'settings' ? await containerTargets() : [],
		dnsReady: tab === 'settings' && dnsSettings() !== null,
		source: sourceView(source) ?? (source ? { kind: 'archive' as const } : null),
		accounts: tab === 'deploy' ? accountOptions() : [],
		current: currentSiteRelease(row.id),
		hook:
			tab === 'deploy' && row.kind === 'static' ? hookView('site', row.id, event.url.origin) : null,
		releases:
			tab === 'releases'
				? listDeploySummaries(row.id, 20, undefined, 'site').map((d) => ({
						id: d.id,
						kind: d.kind,
						status: d.status,
						actor: d.actor,
						startedAt: d.startedAt,
						finishedAt: d.finishedAt,
						releaseDir: d.releaseDir,
						commit: d.commit,
						error: d.error
					}))
				: []
	};
};

type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| {
			kind: string;
			ok: false;
			error: string;
			fieldErrors?: Record<string, string>;
			reason?: FailureReason;
	  };

function ownSite(id: string) {
	const row = getSite(id);
	if (!row || row.kind !== 'static') redirect(303, localizeHref('/sites'));
	return row;
}

function startSiteDeploy(
	event: Parameters<Actions[string]>[0],
	kind: 'git' | 'rollback',
	releaseDir?: string
): Outcome {
	const row = ownSite(event.params.id);
	const actor = signedIn(event).username;
	try {
		const job = startDeploy('site', row.id, { kind, actor, releaseDir });
		audit(
			actor,
			`site.deploy.${kind}`,
			row.id,
			{ job: job.id, releaseDir },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: m.sites_deploy_running(), reason: 'conflict' };
		return { kind, ok: false, error: errText(err) };
	}
}

export const actions: Actions = {
	update: updateSiteAction,
	delete: deleteSiteAction,
	...siteRulesActions(),
	dnsPoint: dnsPointAction,
	...deployHookActions('site', (event) => {
		const row = ownSite(event.params.id ?? '');
		return { id: row.id, source: siteSource(row) };
	}),

	source: async (event) => {
		requireSudo(event);
		const row = ownSite(event.params.id);
		const parsed = await parseForm(event.request, sourceForm.extend({ folder: folderField }));
		const read = parsed.data ? readSource(parsed.data) : null;
		if (!read?.ok) {
			return {
				kind: 'source',
				ok: false,
				error: m.sites_error_invalid(),
				fieldErrors: read?.fieldErrors ?? { folder: m.apps_error_folder() }
			} satisfies Outcome;
		}
		const actor = signedIn(event).username;
		try {
			const before = siteSource(row);
			const next = replaceSource(before, read.source, parsed.data?.sourceKind);
			// a webhook the panel added to the old repository and the old mirror go with it
			let warning: string | null = null;
			if (before?.kind === 'git' && before.url !== next.url) {
				warning = await leaveRepository('site', row.id, before);
				if (before.accountId) await removeMirror(siteMirrorId(row.id), agent);
			}
			const folder = parsed.data?.folder;
			setSiteSource(row.id, { ...next, folder: folder || undefined });
			if (!next.accountId) await ensureSiteDeployKey(getSite(row.id)!);
			audit(
				actor,
				'site.source',
				row.id,
				{ url: next.url, branch: next.branch },
				event.getClientAddress()
			);
			return { kind: 'source', ok: true, ...(warning ? { warning } : {}) } satisfies Outcome;
		} catch (err) {
			return { kind: 'source', ok: false, error: errText(err) } satisfies Outcome;
		}
	},

	deploy: (event) => {
		requireSudo(event);
		const row = ownSite(event.params.id);
		if (siteSource(row)?.kind !== 'git')
			return { kind: 'git', ok: false, error: m.sites_deploy_no_source() } satisfies Outcome;
		return startSiteDeploy(event, 'git');
	},

	rollback: async (event) => {
		requireSudo(event);
		const row = ownSite(event.params.id);
		const parsed = await parseForm(
			event.request,
			z.object({ releaseDir: z.string().max(500) }).strict()
		);
		// only a release this site deployed successfully can be switched back to
		const known = parsed.data
			? listDeploySummaries(row.id, 50, undefined, 'site').find(
					(d) =>
						d.status === 'ok' &&
						d.releaseDir === parsed.data.releaseDir &&
						d.releaseDir.startsWith(`${siteDir(row.id)}/releases/`)
				)
			: undefined;
		if (!known)
			return { kind: 'rollback', ok: false, error: m.sites_error_invalid() } satisfies Outcome;
		return startSiteDeploy(event, 'rollback', known.releaseDir!);
	}
};
