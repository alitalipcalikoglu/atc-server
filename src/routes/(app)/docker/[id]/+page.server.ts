import * as m from '#lib/paraglide/messages.js';
import { forReader } from '#lib/server/auth/reader.js';
import { goneTo } from '#lib/server/platform/gone.js';
import { dnsSettings } from '#lib/server/dns/provider.js';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	clearContainerLogsAction,
	containerActionAction,
	editContainerAction,
	updateContainerAction
} from '#lib/server/docker/docker-actions.js';
import {
	containerLogs,
	inspectContainer,
	listContainers,
	networkNames
} from '#lib/server/docker/docker.js';
import { summarizeContainer } from '#lib/server/docker/docker-view.js';
import { containerForm, formatPorts, splitEnv } from '#lib/docker.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { createSiteAction } from '#lib/server/sites/site-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { log } from '#lib/server/log.js';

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
	const reads = pageReads('container');
	// The network names are for the edit window only: read with the page when it opens on arrival
	// (`?edit=1`), otherwise by the window itself (GET /api/docker/networks). The row still comes
	// from the list: only that says whether a newer image waits and who made the container.
	const editOpen = event.url.searchParams.get('edit') === '1';
	const [detail, networks, all] = await Promise.all([
		inspectContainer(id),
		editOpen ? reads.or(networkNames(), [], 'docker.networks') : null,
		listContainers(true)
	]).catch((err: unknown) => {
		// only a container Docker says it does not have sends back to the list; an answer that did
		// not come is said as that, on a page that can ask again
		if (err instanceof AgentError && err.code === 'not_found') goneTo('/docker');
		log.warn({ page: 'container', err: errMessage(err) }, 'a page could not read what it shows');
		error(503, mayChange(event) ? errText(err) : m.reader_hidden());
	});
	// passwords stand in the environment, and in the command of an image that takes them there
	if (!mayChange(event)) Object.assign(detail, { env: [], cmd: [] });
	const row = all.find((c) => c.id === detail.id);
	if (!row) goneTo('/docker');
	const lines = tab === 'logs' ? await containerLogs(id, LOG_LINES).catch(() => null) : null;
	return forReader(event, {
		tab,
		unread: reads.error,
		// `?edit=1` (from the list menu) opens the edit dialog on arrival
		editOpen,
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
	});
};

export const actions: Actions = {
	container: containerActionAction,
	update: updateContainerAction,
	createSite: createSiteAction,
	edit: editContainerAction,
	logsClear: clearContainerLogsAction
};
