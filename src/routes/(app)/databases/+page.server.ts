import { forReader } from '#lib/server/auth/reader.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	serverOptions,
	standbyAddAction,
	standbyAutoAction,
	standbyCopyAction,
	standbyRemoveAction,
	standbyTakeAction,
	standbyViews
} from '#lib/server/standby/standby-actions.js';
import { createDatabaseAction } from '#lib/server/databases/database-actions.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { statusFor } from '#lib/server/docker/docker-actions.js';
import type { DatabaseSummary } from '#lib/databases.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { pageReads } from '#lib/server/platform/reads.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.databases);
	requireSudo(event);
	const reads = pageReads('databases');
	const [status, containers] = await Promise.all([
		// the same status as the Docker page (its E2E seam included)
		reads.or(statusFor(event), null, 'docker.status'),
		reads.or(shownContainers(), null, 'docker.containers')
	]);
	// a list that did not come is not an empty one: the state of every database is unknown then
	const byName = containers && new Map(containers.map((c) => [c.name, c]));
	const databases: DatabaseSummary[] = listDatabases().map((d) => ({
		id: d.id,
		name: d.name,
		engine: d.engine,
		image: d.image,
		containerName: d.containerName,
		port: d.port,
		state: byName ? (byName.get(d.containerName)?.state ?? null) : undefined,
		imageUpdate: byName?.get(d.containerName)?.imageUpdate ?? false
	}));
	return forReader(event, {
		databases,
		standbys: standbyViews(),
		servers: serverOptions(),
		unread: reads.error,
		// null: Docker was not heard from, which is neither "installed" nor "not installed"
		dockerInstalled: status ? status.installed : null,
		dockerReady: status?.installed === true && status.running
	});
};

export const actions: Actions = {
	create: createDatabaseAction,
	standbyAdd: standbyAddAction,
	standbyCopy: standbyCopyAction,
	standbyTake: standbyTakeAction,
	standbyAuto: standbyAutoAction,
	standbyRemove: standbyRemoveAction
};
