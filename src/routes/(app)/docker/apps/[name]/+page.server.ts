import { forReader } from '#lib/server/auth/reader.js';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { deployHookActions, hookView } from '#lib/server/apps/deploy-hook-actions.js';
import { deployView, listDeploySummaries } from '#lib/server/apps/deploy-records.js';
import { accountOptions, sourceView } from '#lib/server/apps/source-input.js';
import { dnsConnected } from '#lib/server/dns/accounts.js';
import { networkNames } from '#lib/server/docker/docker.js';
import { builtSummary } from '#lib/server/docker/docker-view.js';
import {
	deployImageAction,
	ownImage,
	rollbackImageAction,
	settingsImageAction,
	settingsView,
	sourceImageAction
} from '#lib/server/images/image-actions.js';
import { imageSource, OWN_NETWORKS } from '#lib/server/images/image-apps.js';
import { imageOf, keptImages, runningRelease } from '#lib/server/images/image-releases.js';
import { egressAction, reachAction } from '#lib/server/walls/actions.js';
import { stackWalls } from '#lib/server/walls/view.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { createSiteAction } from '#lib/server/sites/site-actions.js';
import { REFRESH } from '#lib/refresh.js';
import { envToText } from '#lib/env-text.js';
import { PANEL_NETWORK } from '#lib/shared/compose-risk.js';
import type { Actions, PageServerLoad } from './$types';

const TABS = ['deploy', 'releases', 'settings'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.docker);
	requireSudo(event);
	const row = ownImage(event);
	const name = row.stack;
	const asked = event.url.searchParams.get('tab');
	const tab = TABS.find((t) => t === asked) ?? TABS[0];
	const reads = pageReads('docker');
	const [summary, images, networks, current] = await Promise.all([
		reads.or(builtSummary(name), null, 'docker.containers'),
		tab === 'releases' ? reads.or(keptImages(name), null, 'docker.images') : null,
		tab === 'settings' ? reads.or(networkNames(), [], 'docker.networks') : ([] as string[]),
		tab === 'releases' ? runningRelease(name) : null
	]);
	const { env, ...settings } = settingsView(row);
	return forReader(event, {
		tab,
		tabs: TABS,
		name,
		summary,
		unread: reads.error,
		source: mayChange(event) ? sourceView(imageSource(row)) : null,
		accounts: tab === 'deploy' ? accountOptions() : [],
		hook: tab === 'deploy' ? hookView('stack', name, event.url.origin) : null,
		settings: tab === 'settings' ? { ...settings, env: envToText(env) } : null,
		walls: tab === 'settings' ? ((await stackWalls())[name] ?? null) : null,
		networks: [...new Set([...networks, ...settings.networks, PANEL_NETWORK])]
			.filter((n) => !OWN_NETWORKS.includes(n) && (networks.length === 0 || networks.includes(n)))
			.sort(),
		dnsReady: dnsConnected(),
		current,
		releases:
			tab === 'releases'
				? listDeploySummaries(name, 20, undefined, 'stack').map((d) => ({
						...deployView(d),
						// a release is its image here
						onDisk:
							images === null ||
							(d.releaseDir !== null && images.includes(imageOf(name, d.releaseDir)))
					}))
				: []
	});
};

export const actions: Actions = {
	egress: egressAction('stack'),
	reach: reachAction('stack'),
	deploy: deployImageAction,
	rollback: rollbackImageAction,
	source: sourceImageAction,
	settings: settingsImageAction,
	createSite: createSiteAction,
	...deployHookActions('stack', (event) => {
		const row = ownImage(event);
		return { id: row.stack, source: imageSource(row) };
	})
};
