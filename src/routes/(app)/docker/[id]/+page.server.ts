import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { containerActionAction } from '#lib/server/docker-actions.js';
import { containerLogs, inspectContainer, listContainers } from '#lib/server/docker.js';
import { summarizeContainer } from '#lib/server/docker-view.js';
import { envNames, formatPorts } from '#lib/docker.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import type { Actions, PageServerLoad } from './$types';

const TABS = ['overview', 'logs'] as const;
const LOG_LINES = 200;

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const id = event.params.id;
	const [detail, list] = await Promise.all([
		inspectContainer(id).catch(() => null),
		listContainers(true).catch(() => [])
	]);
	if (!detail) redirect(303, localizeHref('/docker'));
	const row = list.find((c) => c.id === detail.id || c.id.startsWith(detail.id.slice(0, 12)));
	const lines = tab === 'logs' ? await containerLogs(id, LOG_LINES).catch(() => null) : null;
	return {
		tab,
		container: row
			? summarizeContainer(row)
			: summarizeContainer({
					id: detail.id,
					name: detail.name,
					image: detail.image,
					state: detail.state,
					status: detail.status,
					created: '',
					labels: detail.labels,
					ports: detail.ports,
					managed: detail.labels['atc.managed'] === 'true',
					composeProject: null
				}),
		detail: {
			created: row?.created ?? null,
			startedAt: detail.startedAt,
			exitCode: detail.exitCode,
			restartPolicy: detail.restartPolicy,
			health: detail.health,
			envNames: envNames(detail.env),
			mounts: detail.mounts,
			networks: detail.networks,
			ports: formatPorts(detail.ports)
		},
		logs: lines?.map((l) => ({ stream: l.stream, line: l.line })) ?? null
	};
};

export const actions: Actions = { container: containerActionAction };
