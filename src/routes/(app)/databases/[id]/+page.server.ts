import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	controlAction,
	deleteDatabaseAction,
	deleteDumpAction,
	dumpAction,
	ownDatabase,
	restoreAction,
	passwordAction,
	updateDatabaseAction
} from '#lib/server/database-actions.js';
import { connectionInfo, listDumps, secretsOf } from '#lib/server/databases.js';
import { listContainers } from '#lib/server/docker.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['overview', 'connection', 'dumps', 'settings'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.database);
	requireSudo(event);
	const row = ownDatabase(event.params.id);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const containers = await listContainers(true).catch(() => []);
	const container = containers.find((c) => c.name === row.containerName);
	return {
		tab,
		database: {
			id: row.id,
			name: row.name,
			engine: row.engine,
			image: row.image,
			containerName: row.containerName,
			port: row.port,
			state: container?.state ?? null,
			dbName: row.dbName,
			dbUser: row.dbUser
		},
		overview: {
			volume: row.volume,
			createdAt: row.createdAt
		},
		// the password is only sent with the tab that shows it
		connection: tab === 'connection' ? connectionInfo(row, secretsOf(row)) : null,
		dumps:
			tab === 'dumps'
				? listDumps(row.id, 50).map((d) => ({
						id: d.id,
						size: d.size,
						status: d.status,
						error: d.error,
						createdAt: d.createdAt,
						finishedAt: d.finishedAt,
						file: d.path.split('/').pop() ?? String(d.id)
					}))
				: []
	};
};

export const actions: Actions = {
	control: controlAction,
	dump: dumpAction,
	restore: restoreAction,
	deleteDump: deleteDumpAction,
	update: updateDatabaseAction,
	password: passwordAction,
	delete: deleteDatabaseAction
};
