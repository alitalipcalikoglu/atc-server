import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { branchName, gitUrl, listApps, listDeploys } from '#lib/server/apps.js';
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
import { getSite, parseDomains } from '#lib/server/sites.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['deploy', 'releases', 'settings'] as const;
/** The log dialog shows the end of a long log; the full text stays in the database. */
const LOG_TAIL = 32 * 1024;

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const load: PageServerLoad = (event) => {
	event.depends(REFRESH.site);
	requireSudo(event);
	const row = getSite(event.params.id);
	// an unknown id or a proxy/app site has no deploys: back to the list (also after a delete)
	if (!row || row.kind !== 'static') redirect(303, localizeHref('/sites'));
	const tab = z
		.enum(TABS)
		.catch('deploy')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const source = siteSource(row);
	const apps = listApps().map((a) => ({ id: a.id, name: a.name }));
	return {
		tab,
		apps,
		site: {
			id: row.id,
			name: row.name,
			domains: parseDomains(row),
			kind: row.kind,
			upstream: row.upstream ?? '',
			appId: row.appId ?? '',
			appName: '',
			tls: row.tls,
			spa: row.spa,
			enabled: row.enabled
		},
		source:
			source?.kind === 'git'
				? {
						kind: 'git' as const,
						url: source.url,
						branch: source.branch,
						publicKey: source.publicKey ?? ''
					}
				: source
					? { kind: 'archive' as const }
					: null,
		current: currentSiteRelease(row.id),
		releases:
			tab === 'releases'
				? listDeploys(row.id, 20, undefined, 'site').map((d) => ({
						id: d.id,
						kind: d.kind,
						status: d.status,
						actor: d.actor,
						startedAt: d.startedAt,
						finishedAt: d.finishedAt,
						releaseDir: d.releaseDir,
						commit: d.commit,
						error: d.error,
						log: d.log.length > LOG_TAIL ? d.log.slice(-LOG_TAIL) : d.log
					}))
				: []
	};
};

type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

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
	const actor = event.locals.user!.username;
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
			return { kind, ok: false, error: m.sites_deploy_running() };
		return { kind, ok: false, error: errMessage(err) };
	}
}

export const actions: Actions = {
	update: updateSiteAction,
	delete: deleteSiteAction,

	source: async (event) => {
		requireSudo(event);
		const row = ownSite(event.params.id);
		const parsed = await parseForm(
			event.request,
			z.object({ url: gitUrl, branch: branchName }).strict()
		);
		if (!parsed.data) {
			return {
				kind: 'source',
				ok: false,
				error: m.sites_error_invalid(),
				fieldErrors: Object.fromEntries(
					Object.keys(parsed.fieldErrors).map((k) => [
						k,
						k === 'url' ? m.sites_source_error_url() : m.sites_source_error_branch()
					])
				)
			} satisfies Outcome;
		}
		const actor = event.locals.user!.username;
		try {
			const before = siteSource(row);
			setSiteSource(row.id, {
				kind: 'git',
				url: parsed.data.url,
				branch: parsed.data.branch,
				publicKey: before?.kind === 'git' ? before.publicKey : undefined
			});
			await ensureSiteDeployKey(getSite(row.id)!);
			audit(
				actor,
				'site.source',
				row.id,
				{ url: parsed.data.url, branch: parsed.data.branch },
				event.getClientAddress()
			);
			return { kind: 'source', ok: true } satisfies Outcome;
		} catch (err) {
			return { kind: 'source', ok: false, error: errMessage(err) } satisfies Outcome;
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
			? listDeploys(row.id, 50, undefined, 'site').find(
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
