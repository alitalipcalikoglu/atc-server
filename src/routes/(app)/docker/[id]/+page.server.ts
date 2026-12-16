import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	clearContainerLogsAction,
	containerActionAction,
	editContainerAction
} from '#lib/server/docker-actions.js';
import { containerLogs, inspectContainer, networkNames } from '#lib/server/docker.js';
import { summarizeContainer } from '#lib/server/docker-view.js';
import { COMPOSE_LABEL, containerForm, formatPorts, splitEnv } from '#lib/docker.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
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
	const [detail, networks] = await Promise.all([
		inspectContainer(id).catch(() => null),
		networkNames().catch(() => [])
	]);
	if (!detail) redirect(303, localizeHref('/docker'));
	const lines = tab === 'logs' ? await containerLogs(id, LOG_LINES).catch(() => null) : null;
	return {
		tab,
		// `?edit=1` (from the list menu) opens the edit dialog on arrival
		editOpen: event.url.searchParams.get('edit') === '1',
		networks,
		form: containerForm(detail),
		// the inspect answer carries everything the summary needs: no second listing of every container
		container: summarizeContainer({
			id: detail.id,
			name: detail.name,
			image: detail.image,
			state: detail.state,
			status: detail.status,
			created: '',
			labels: detail.labels,
			ports: detail.ports,
			managed: detail.labels['atc.managed'] === 'true',
			composeProject: detail.labels[COMPOSE_LABEL] ?? null
		}),
		detail: {
			created: detail.created,
			startedAt: detail.startedAt,
			exitCode: detail.exitCode,
			restartPolicy: detail.restartPolicy,
			health: detail.health,
			env: splitEnv(detail.env),
			mounts: detail.mounts,
			networks: detail.networks,
			ports: formatPorts(detail.ports)
		},
		logs: lines?.map((l) => ({ stream: l.stream, line: l.line })) ?? null
	};
};

export const actions: Actions = {
	container: containerActionAction,
	edit: editContainerAction,
	logsClear: clearContainerLogsAction
};
