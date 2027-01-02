import { forReader } from '#lib/server/auth/reader.js';
import { dnsConnected } from '#lib/server/dns/accounts.js';
import { z } from 'zod';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	addRegistryAction,
	containerActionAction,
	createContainerAction,
	createNetworkAction,
	createVolumeAction,
	installAction,
	pruneAction,
	pullAction,
	removeImageAction,
	removeNetworkAction,
	removeRegistryAction,
	updateNetworkAction,
	removeVolumeAction,
	statusFor,
	updateContainerAction
} from '#lib/server/docker/docker-actions.js';
import {
	containerSummaries,
	imageSummaries,
	networkSummaries,
	stackSummaries,
	volumeSummaries
} from '#lib/server/docker/docker-view.js';
import { registryViews } from '#lib/server/docker/registry-accounts.js';
import { networkNames } from '#lib/server/docker/docker.js';
import {
	createStackAction,
	deleteStackAction,
	stackVerbAction,
	updateStackAction
} from '#lib/server/docker/stack-actions.js';
import { createImageAction } from '#lib/server/images/image-actions.js';
import { accountOptions } from '#lib/server/apps/source-input.js';
import { createSiteAction } from '#lib/server/sites/site-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { egressAction, reachAction } from '#lib/server/walls/actions.js';
import { stackWalls } from '#lib/server/walls/view.js';
import { pageReads } from '#lib/server/platform/reads.js';

const TABS = ['containers', 'images', 'volumes', 'networks', 'stacks', 'settings'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.docker);
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('containers')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const reads = pageReads('docker');
	const status = await reads.or(statusFor(event), null, 'docker.status');
	const ready = status?.installed === true && status.running;
	// a list that did not come keeps the page up, with the reason beside what is shown
	let listUnread = false;
	const guard = <T>(work: Promise<T>, fallback: T): Promise<T> =>
		reads.or(
			work.catch((err: unknown) => {
				listUnread = true;
				throw err;
			}),
			fallback,
			tab
		);
	// the containers tab needs the network names too, for the create dialog: read side by side
	const [containers, networkNamesList] =
		ready && tab === 'containers'
			? await Promise.all([guard(containerSummaries(), []), guard(networkNames(), [])])
			: [[], []];
	const lists = {
		images: ready && tab === 'images' ? await guard(imageSummaries(), []) : [],
		volumes: ready && tab === 'volumes' ? await guard(volumeSummaries(), []) : [],
		networks: ready && tab === 'networks' ? await guard(networkSummaries(), []) : [],
		stacks: ready && tab === 'stacks' ? await guard(stackSummaries(), []) : []
	};
	return forReader(event, {
		tab,
		walls: tab === 'stacks' ? await stackWalls() : {},
		status,
		unread: reads.error,
		// the list of the tab did not come: the tab draws no "nothing here"
		listUnread,
		containers,
		...lists,
		networkNames: networkNamesList,
		registries: tab === 'settings' ? registryViews() : [],
		dnsReady: dnsConnected(),
		accounts: tab === 'stacks' && mayChange(event) ? accountOptions() : []
	});
};

export const actions: Actions = {
	egress: egressAction('stack'),
	reach: reachAction('stack'),
	install: installAction,
	addRegistry: addRegistryAction,
	removeRegistry: removeRegistryAction,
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
	createImage: createImageAction,
	updateStack: updateStackAction,
	stackVerb: stackVerbAction,
	deleteStack: deleteStackAction
};
