import { goneTo } from '#lib/server/platform/gone.js';
import { vpnAccess } from '#lib/server/vpn/view.js';
import { gateOf, pastGate } from '#lib/server/sites/gate.js';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { listApps } from '#lib/server/apps/apps.js';
import { listDeploySummaries } from '#lib/server/apps/deploy-records.js';
import { currentSiteRelease, siteSource } from '#lib/server/sites/site-deploy.js';
import {
	deleteSiteAction,
	deploySiteAction,
	ownStaticSite as ownSite,
	updateSiteAction
} from '#lib/server/sites/site-actions.js';
import {
	siteBuildAction,
	siteRollbackAction,
	siteSourceAction
} from '#lib/server/sites/site-source-actions.js';
import { containerTargets } from '#lib/server/sites/container-sites.js';
import { getSite, siteView } from '#lib/server/sites/sites.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';
import { listRuntimes } from '#lib/server/apps/app-runtime.js';
import { siteBuild } from '#lib/server/sites/site-build.js';
import { DEFAULT_BUILD, type SiteBuildView } from '#lib/site-build.js';
import { envToText } from '#lib/env-text.js';
import { dnsPointAction } from '#lib/server/dns/site-actions.js';
import { cachePurgeAction } from '#lib/server/dns/purge.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { deployHookActions, hookView } from '#lib/server/apps/deploy-hook-actions.js';
import { rulesView } from '#lib/server/sites/site-rules.js';
import { filterActions, filterView } from '#lib/server/sites/filter-actions.js';
import { visitsView } from '#lib/server/sites/visits.js';
import { siteRulesActions } from '#lib/server/sites/site-rules-actions.js';
import { accountOptions, sourceView } from '#lib/server/apps/source-input.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

function buildView(row: SiteRow): SiteBuildView {
	const b = siteBuild(row);
	return {
		on: b !== null,
		commands: b?.commands.join('\n') ?? DEFAULT_BUILD.commands,
		rootDir: b?.rootDir ?? '',
		output: b?.output ?? DEFAULT_BUILD.output,
		nodeVersion: b?.nodeVersion ?? '',
		env: envToText(b?.env ?? {})
	};
}

const TABS = ['deploy', 'releases', 'access', 'shield', 'cache', 'log', 'settings'] as const;
/** Only a static site has deploys and releases; every site has rules and settings. */
const tabsFor = (kind: string): readonly (typeof TABS)[number][] =>
	kind === 'static' ? TABS : ['access', 'shield', 'cache', 'log', 'settings'];

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.site);
	requireSudo(event);
	const row = getSite(event.params.id);
	// an unknown id: back to the list (also after a delete)
	if (!row) goneTo('/sites');
	const tabs = tabsFor(row.kind);
	const asked = event.url.searchParams.get('tab');
	const tab = tabs.find((t) => t === asked) ?? tabs[0];
	const source = siteSource(row);
	// only the settings tab offers the app picker
	const apps = tab === 'settings' ? listApps().map((a) => ({ id: a.id, name: a.name })) : [];
	const gate = mayChange(event) ? gateOf(row) : null;
	return {
		tab,
		tabs,
		rules: ['access', 'shield', 'cache', 'log'].includes(tab) ? rulesView(row) : null,
		shield: tab === 'shield' ? await filterView() : null,
		visits: tab === 'log' ? await visitsView(row.id, event.url.searchParams) : null,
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
		// the link lets its holder in: for those who may open the site to everybody
		gate,
		doors: gate ? await pastGate(row) : [],
		targets: tab === 'settings' ? await containerTargets() : [],
		dnsReady:
			(tab === 'settings' && dnsSettings() !== null) ||
			// only Cloudflare keeps copies of a site
			(tab === 'cache' && dnsSettings()?.kind === 'cloudflare'),
		source: sourceView(source) ?? (source ? { kind: 'archive' as const } : null),
		accounts: tab === 'deploy' ? accountOptions() : [],
		current: currentSiteRelease(row.id),
		build: tab === 'deploy' ? buildView(row) : null,
		runtimes: tab === 'deploy' ? (await listRuntimes().catch(() => [])).map((r) => r.version) : [],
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

export const actions: Actions = {
	update: updateSiteAction,
	delete: deleteSiteAction,
	...siteRulesActions(),
	dnsPoint: dnsPointAction,
	cachePurge: cachePurgeAction,
	...filterActions(),
	...deployHookActions('site', (event) => {
		const row = ownSite(event.params.id ?? '');
		return { id: row.id, source: siteSource(row) };
	}),

	source: siteSourceAction,
	build: siteBuildAction,
	deploy: deploySiteAction,
	rollback: siteRollbackAction
};
