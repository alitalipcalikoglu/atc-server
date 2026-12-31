import { forReader } from '#lib/server/auth/reader.js';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	adoptHostAction,
	dropRestoreAction,
	checkAction,
	repairAction,
	connectAction,
	gapAcceptAction,
	gapAddAction,
	installAction,
	planAction,
	planFlagAction,
	planPauseAction,
	planPauseManyAction,
	pullDumpAction,
	removeAction,
	renameRepoAction,
	scheduleRepoAction,
	clearRunsAction,
	deleteAllSnapshotsAction,
	deleteRestoreAction,
	deleteSnapshotAction,
	restoreAction,
	runAction,
	testAction,
	unlockAction
} from '#lib/server/backup/backup-actions.js';
import {
	depotAddAction,
	depotCodeAction,
	depotEditAction,
	depotInstallAction,
	depotLookAction,
	depotRemoveAction,
	depotRemoveClientAction,
	depotSwitchAction,
	depotView
} from '#lib/server/depot/actions.js';
import { loadBackups } from '#lib/server/backup/backup-view.js';
import { BACKUP_TABS, SNAPSHOT_FILTERS } from '#lib/backups.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.backups);
	requireSudo(event);
	const tab = z
		.enum(BACKUP_TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const tag = z
		.enum(SNAPSHOT_FILTERS)
		.catch('all')
		.parse(event.url.searchParams.get('tag') ?? undefined);
	const repo = event.url.searchParams.get('repo') ?? undefined;
	const page = z.coerce
		.number()
		.int()
		.min(1)
		.max(1_000_000)
		.catch(1)
		.parse(event.url.searchParams.get('page') ?? undefined);
	const [backups, depot] = await Promise.all([
		loadBackups(tab, tag, repo, page),
		tab === 'service' ? depotView(event) : null
	]);
	return forReader(event, { tab, tag, depot, ...backups });
};

export const actions: Actions = {
	install: installAction,
	connect: connectAction,
	test: testAction,
	unlock: unlockAction,
	repair: repairAction,
	adoptHost: adoptHostAction,
	dropRestore: dropRestoreAction,
	remove: removeAction,
	repoRename: renameRepoAction,
	repoSchedule: scheduleRepoAction,
	plan: planAction,
	planFlag: planFlagAction,
	planPause: planPauseAction,
	planPauseMany: planPauseManyAction,
	gapAdd: gapAddAction,
	gapAccept: gapAcceptAction,
	run: runAction,
	check: checkAction,
	restore: restoreAction,
	deleteRestore: deleteRestoreAction,
	deleteSnapshot: deleteSnapshotAction,
	deleteAllSnapshots: deleteAllSnapshotsAction,
	clearRuns: clearRunsAction,
	pullDump: pullDumpAction,
	depotInstall: depotInstallAction,
	depotSwitch: depotSwitchAction,
	depotRemove: depotRemoveAction,
	depotAdd: depotAddAction,
	depotEdit: depotEditAction,
	depotRemoveClient: depotRemoveClientAction,
	depotCode: depotCodeAction,
	depotLook: depotLookAction
};
