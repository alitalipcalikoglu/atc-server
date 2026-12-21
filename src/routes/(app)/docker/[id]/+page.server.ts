import { dnsSettings } from '#lib/server/dns/provider.js';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	clearContainerLogsAction,
	containerActionAction,
	editContainerAction,
	updateContainerAction
} from '#lib/server/docker-actions.js';
import {
	containerLogs,
	inspectContainer,
	listContainers,
	networkNames
} from '#lib/server/docker.js';
import { summarizeContainer } from '#lib/server/docker-view.js';
import { containerForm, formatPorts, splitEnv } from '#lib/docker.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import { listSites } from '#lib/server/sites.js';
import { createSiteAction } from '#lib/server/site-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['overview', 'logs', 'console'] as const;
const LOG_LINES = 200;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.container);
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const id = event.params.id;
	const [detail, networks, all] = await Promise.all([
		inspectContainer(id).catch(() => null),
		networkNames().catch(() => []),
		listContainers(true).catch(() => [])
	]);
	const row = all.find((c) => c.id === detail?.id);
	if (!detail || !row) redirect(303, localizeHref('/docker'));
	const lines = tab === 'logs' ? await containerLogs(id, LOG_LINES).catch(() => null) : null;
	return {
		tab,
		// `?edit=1` (from the list menu) opens the edit dialog on arrival
		editOpen: event.url.searchParams.get('edit') === '1',
		networks,
		form: containerForm(detail),
		container: summarizeContainer(row, listSites()),
		detail: {
			created: detail.created,
			startedAt: detail.startedAt,
			exitCode: detail.exitCode,
			restartPolicy: detail.restartPolicy,
			memoryBytes: detail.memoryBytes ?? 0,
			cpus: (detail.nanoCpus ?? 0) / 1e9,
			health: detail.health,
			env: splitEnv(detail.env),
			mounts: detail.mounts,
			networks: detail.networks,
			ports: formatPorts(detail.ports)
		},
		logs: lines?.map((l) => ({ stream: l.stream, line: l.line })) ?? null,
		dnsReady: dnsSettings() !== null
	};
};

export const actions: Actions = {
	container: containerActionAction,
	update: updateContainerAction,
	createSite: createSiteAction,
	edit: editContainerAction,
	logsClear: clearContainerLogsAction
};
