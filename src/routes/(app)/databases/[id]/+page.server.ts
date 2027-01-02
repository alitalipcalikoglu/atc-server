import { runHereAction } from '#lib/server/standby/standby-actions.js';
import { forReader } from '#lib/server/auth/reader.js';
import { totalmem } from 'node:os';
import { z } from 'zod';
import { suggestedDbMemoryMb } from '#lib/databases.js';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	controlAction,
	deleteDatabaseAction,
	deleteDumpAction,
	dumpAction,
	ownDatabase,
	restoreAction,
	restoreNewAction,
	passwordAction,
	rebuildAction,
	testConnectionAction,
	updateDatabaseAction,
	upgradeAction,
	versionAction
} from '#lib/server/databases/database-actions.js';
import { rewindAction, rewindSetAction } from '#lib/server/databases/rewind-actions.js';
import { queryAction, removeRowAction, saveRowAction } from '#lib/server/databases/data-actions.js';
import { dataPage } from '#lib/server/databases/data-view.js';
import { connectionInfo } from '#lib/server/databases/connection.js';
import { countDumps, listDumps } from '#lib/server/databases/dumps.js';
import { rewindView } from '#lib/server/databases/rewind.js';
import { copyJobKind, provisionJobKind } from '#lib/server/databases/holds.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import { runningJob } from '#lib/server/platform/jobs.js';

/** The dumps tab lists this many of the newest dumps and says how many there are in all. */
const DUMPS_SHOWN = 50;
import { inspectContainer, shownContainers } from '#lib/server/docker/docker.js';
import { isKeyValue, showsPassword } from '#lib/server/databases/engines/key-value.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { pageReads } from '#lib/server/platform/reads.js';

const TABS = ['overview', 'data', 'dumps', 'settings'] as const;

/** How far the first setup of a database got; see `Overview` of the tab. */
const setupOf = (row: DatabaseRow): 'done' | 'making' | 'failed' =>
	row.made
		? 'done'
		: [provisionJobKind, copyJobKind].some((kind) => runningJob(kind(row.id)))
			? 'making'
			: 'failed';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.database);
	requireSudo(event);
	const row = ownDatabase(event.params.id);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const reads = pageReads('database');
	const containers = await reads.or(shownContainers(), null, 'docker.containers');
	const container = containers?.find((c) => c.name === row.containerName);
	// a Redis or Valkey of an older panel, whose password stands in the list of processes
	const passwordShown =
		isKeyValue(row.engine) && container?.state === 'running'
			? await inspectContainer(container.id).then(
					(c) => showsPassword(c.cmd),
					() => false
				)
			: false;
	return forReader(event, {
		tab,
		passwordShown,
		unread: reads.error,
		database: {
			id: row.id,
			name: row.name,
			engine: row.engine,
			image: row.image,
			containerName: row.containerName,
			port: row.port,
			// undefined: Docker did not answer, so the container is neither there nor gone
			state: containers ? (container?.state ?? null) : undefined,
			imageUpdate: container?.imageUpdate ?? false,
			dbName: row.dbName,
			dbUser: row.dbUser,
			memoryMb: row.memoryMb,
			replicaSet: row.replicaSet
		},
		// what the settings form offers as a memory limit
		memorySuggestMb: suggestedDbMemoryMb(totalmem()),
		overview: {
			volume: row.volume,
			movedTo: row.movedTo,
			guarded: row.guard !== null,
			setup: setupOf(row),
			createdAt: row.createdAt
		},
		// the password is only sent with the tab that shows it (behind "Show")
		connection: tab === 'overview' && mayChange(event) ? connectionInfo(row, secretsOf(row)) : null,
		data:
			tab === 'data'
				? await dataPage(row, container?.state === 'running', event.url.searchParams)
				: null,
		rewind: tab === 'dumps' ? await rewindView(row) : null,
		dumpsTotal: tab === 'dumps' ? countDumps(row.id) : 0,
		dumps:
			tab === 'dumps'
				? listDumps(row.id, DUMPS_SHOWN).map((d) => ({
						id: d.id,
						size: d.size,
						status: d.status,
						error: d.error,
						createdAt: d.createdAt,
						finishedAt: d.finishedAt,
						file: d.path.split('/').pop() ?? String(d.id)
					}))
				: []
	});
};

export const actions: Actions = {
	control: controlAction,
	dump: dumpAction,
	restore: restoreAction,
	restoreNew: restoreNewAction,
	deleteDump: deleteDumpAction,
	rewindSet: rewindSetAction,
	rewind: rewindAction,
	update: updateDatabaseAction,
	upgrade: upgradeAction,
	rebuild: rebuildAction,
	version: versionAction,
	password: passwordAction,
	runHere: runHereAction,
	test: testConnectionAction,
	delete: deleteDatabaseAction,
	dataSave: saveRowAction,
	dataRemove: removeRowAction,
	dataQuery: queryAction
};
