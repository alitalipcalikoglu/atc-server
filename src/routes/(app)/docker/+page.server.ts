import { dnsSettings } from '#lib/server/dns/provider.js';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	containerActionAction,
	createContainerAction,
	createNetworkAction,
	createVolumeAction,
	installAction,
	pruneAction,
	pullAction,
	removeImageAction,
	removeNetworkAction,
	updateNetworkAction,
	removeVolumeAction,
	statusFor,
	updateContainerAction
} from '#lib/server/docker-actions.js';
import {
	containerSummaries,
	imageSummaries,
	networkSummaries,
	pruneImpact,
	stackSummaries,
	volumeSummaries
} from '#lib/server/docker-view.js';
import { networkNames } from '#lib/server/docker.js';
import {
	createStackAction,
	deleteStackAction,
	stackVerbAction,
	updateStackAction
} from '#lib/server/stack-actions.js';
import { createSiteAction } from '#lib/server/site-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['containers', 'images', 'volumes', 'networks', 'stacks', 'settings'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.docker);
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('containers')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const status = await statusFor(event).catch(() => null);
	const ready = status?.installed === true && status.running;
	// a stopped or unreachable engine shows its own state instead of failing the page
	const guard = <T>(work: Promise<T>, fallback: T): Promise<T> => work.catch(() => fallback);
	return {
		tab,
		status,
		containers: ready && tab === 'containers' ? await guard(containerSummaries(), []) : [],
		images: ready && tab === 'images' ? await guard(imageSummaries(), []) : [],
		volumes: ready && tab === 'volumes' ? await guard(volumeSummaries(), []) : [],
		networks: ready && tab === 'networks' ? await guard(networkSummaries(), []) : [],
		// the containers tab needs only the network names, for the create dialog
		networkNames: ready && tab === 'containers' ? await guard(networkNames(), []) : [],
		stacks: ready && tab === 'stacks' ? await guard(stackSummaries(), []) : [],
		impact: ready && tab === 'settings' ? await guard(pruneImpact(), null) : null,
		dnsReady: dnsSettings() !== null
	};
};

export const actions: Actions = {
	install: installAction,
	container: containerActionAction,
	update: updateContainerAction,
	createSite: createSiteAction,
	pull: pullAction,
	create: createContainerAction,
	removeImage: removeImageAction,
	removeVolume: removeVolumeAction,
	prune: pruneAction,
	createVolume: createVolumeAction,
	createNetwork: createNetworkAction,
	removeNetwork: removeNetworkAction,
	editNetwork: updateNetworkAction,
	createStack: createStackAction,
	updateStack: updateStackAction,
	stackVerb: stackVerbAction,
	deleteStack: deleteStackAction
};
