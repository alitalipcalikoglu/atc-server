import { requireSudo } from '#lib/server/auth/guard.js';
import { createDatabaseAction } from '#lib/server/database-actions.js';
import { listDatabases } from '#lib/server/databases.js';
import { listContainers } from '#lib/server/docker.js';
import { statusFor } from '#lib/server/docker-actions.js';
import type { DatabaseSummary } from '#lib/databases.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.databases);
	requireSudo(event);
	const [status, containers] = await Promise.all([
		// the same status as the Docker page (its E2E seam included)
		statusFor(event).catch(() => null),
		listContainers(true).catch(() => [])
	]);
	const byName = new Map(containers.map((c) => [c.name, c]));
	const databases: DatabaseSummary[] = listDatabases().map((d) => ({
		id: d.id,
		name: d.name,
		engine: d.engine,
		image: d.image,
		containerName: d.containerName,
		port: d.port,
		state: byName.get(d.containerName)?.state ?? null,
		imageUpdate: byName.get(d.containerName)?.imageUpdate ?? false
	}));
	return {
		databases,
		dockerInstalled: status?.installed === true,
		dockerReady: status?.installed === true && status.running
	};
};

export const actions: Actions = { create: createDatabaseAction };
