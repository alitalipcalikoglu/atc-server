import { forReader } from '#lib/server/auth/reader.js';
import type { RecipeView } from '#lib/apps.js';
import { storedList } from '#lib/server/platform/stored-list.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { cacheUsage } from '#lib/server/apps/app-caches.js';
import { getRules } from '#lib/server/notify/events.js';
import { releaseWrites } from '#lib/server/apps/release-writes.js';
import { appWalls } from '#lib/server/walls/view.js';
import { egressAction, reachAction } from '#lib/server/walls/actions.js';
import { vpnAccess } from '#lib/server/vpn/view.js';
import { userDiskUse, quotaStatus } from '#lib/server/host/disk-quota.js';
import { z } from 'zod';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	checkAction,
	deleteFailedReleasesAction,
	clearCacheAction,
	deleteOrphanDirsAction,
	deleteReleaseAction,
	deployAction,
	runScriptAction,
	rollbackAction
} from '#lib/server/apps/release-actions.js';
import {
	deleteAppAction,
	envAction,
	flushAction,
	persistAction,
	processAction,
	recipeAction,
	backupBeforeAction,
	zeroDowntimeAction,
	strictHealthAction,
	sourceAction,
	updateAppAction
} from '#lib/server/apps/app-actions.js';
import { appRevisions, ownApp } from '#lib/server/apps/action-outcome.js';
import {
	aggregateProcesses,
	appLogs,
	appProcessList,
	entryName,
	listRuntimes,
	summarizeProcess
} from '#lib/server/apps/app-runtime.js';
import {
	deployCounts,
	liveCommit,
	lastStartedWith,
	deployView,
	listDeploySummaries
} from '#lib/server/apps/deploy-records.js';
import {
	appEnv,
	appRecipe,
	appSharedPaths,
	appSource,
	currentRoot,
	startsWithNpm
} from '#lib/server/apps/apps.js';
import { envToText } from '#lib/env-text.js';
import { fileActions } from '#lib/server/host/file-actions.js';
import { configFiles, loadFileList } from '#lib/server/host/files-view.js';
import { listPackageScripts } from '#lib/server/apps/app-scripts.js';
import { listReleaseDirs, orphanDirs, totalBytes } from '#lib/server/apps/release-dirs.js';
import { linkedSite } from '#lib/server/sites/container-sites.js';
import { phpOf } from '#lib/server/apps/php-settings.js';
import { phpVersionOf, phpVersions } from '#lib/server/apps/php-runtimes.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import {
	archiveSource,
	diskLimitValue,
	healthNote,
	joinArgs,
	memoryToMb,
	phpValues,
	startValues
} from '#lib/apps.js';
import { deployHookActions, hookView } from '#lib/server/apps/deploy-hook-actions.js';
import { accountOptions, sourceView } from '#lib/server/apps/source-input.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

import { databaseSteps, parseDbChange } from '#lib/server/apps/deploy-db.js';
import { recoveryView } from '#lib/server/apps/deploy-recovery.js';

const TABS = ['overview', 'deploy', 'releases', 'logs', 'env', 'files', 'settings'] as const;
const LOG_LINES = 200;
/** The release history shows this many records; cleanup actions cover every record. */
const RELEASES_SHOWN = 20;
const RELEASE_NAME_RE = /^[\w.-]{1,100}$/;

const NO_SETTINGS = { vpn: null, walls: null, settings: null, runtimes: [], php: [], quota: null };

/** What the settings tab alone shows. */
async function settingsPart(row: ReturnType<typeof ownApp>) {
	return {
		vpn: await vpnAccess('app', { id: row.id, name: row.name }),
		walls: await appWalls(row),
		settings: {
			name: row.name,
			rootDir: row.rootDir,
			...startValues(row),
			script: row.script,
			args: joinArgs(storedList(row.args, () => [])),
			nodeVersion: row.nodeVersion ?? '',
			...phpValues(phpOf(row)),
			instances: String(row.instances),
			execMode: row.execMode,
			healthPath: row.healthPath ?? '',
			healthTimeoutSec: String(Math.round(row.healthTimeoutMs / 1000)),
			healthStatuses: row.healthStatuses,
			maxMemoryMb: memoryToMb(row.maxMemory),
			...diskLimitValue(row.diskLimitMb),
			sharedPaths: appSharedPaths(row).join('\n')
		},
		runtimes: (await listRuntimes().catch(() => [])).map((r) => r.version),
		php: await phpVersions().catch(() => []),
		quota: await quotaStatus().catch(() => null)
	};
}

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.app);
	requireSudo(event);
	const row = ownApp(event.params.id);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	// the agent reads below are independent: they run side by side, each only for its tab
	const none = Promise.resolve(null);
	const work = currentRoot(row);
	const reads = pageReads('app');
	let dirsUnread = false;
	const listing = appProcessList(row).catch(() => undefined);
	const [list, releaseDirs, files, config, scripts, writes, disk, cacheBytes] = await Promise.all([
		listing,
		// what the deploys left on disk: sizes per release, leftovers without a record, failed attempts
		tab === 'releases'
			? reads.or(
					listReleaseDirs(row.dir).catch((err: unknown) => {
						dirsUnread = true;
						throw err;
					}),
					[],
					'releases'
				)
			: Promise.resolve([]),
		// the Files tab browses the app directory only and opens at the current release
		tab === 'files' ? loadFileList(event.url, row.dir, row.currentRelease) : none,
		tab === 'files' && work ? configFiles(work) : Promise.resolve([]),
		// the Deploy tab lists the release's package.json scripts with a run button each
		tab === 'deploy' && work ? listPackageScripts(work) : Promise.resolve([]),
		tab === 'overview' ? reads.or(releaseWrites(row), [], 'release writes') : Promise.resolve([]),
		(tab === 'overview' || tab === 'settings') && row.diskLimitMb ? userDiskUse(row.user) : none,
		// what the package managers keep between deploys; unknown is shown as nothing to clear
		tab === 'releases' ? reads.or(cacheUsage(row), 0, 'cache') : Promise.resolve(0)
	]);
	const p = list === undefined ? undefined : aggregateProcesses(list);
	const source = appSource(row);
	const revisions = appRevisions(row);
	// the releases tab shows the newest records and counts the rest in the database
	const deploys =
		tab === 'releases' ? listDeploySummaries(row.id, RELEASES_SHOWN, undefined, 'app') : [];
	const dirOf = (path: string | null) => releaseDirs.find((d) => d.path === path);
	const counts = deployCounts(
		row.id,
		'app',
		tab === 'releases' ? releaseDirs.map((d) => d.path) : []
	);
	const failedDirs = new Set([...counts.failedDirs].filter((p) => p !== row.currentRelease));
	// `?release=<name>` opens that release directory in the file manager dialog
	const releaseParam = event.url.searchParams.get('release');
	const openDir =
		tab === 'releases' && releaseParam && RELEASE_NAME_RE.test(releaseParam)
			? releaseDirs.find((d) => d.name === releaseParam)
			: undefined;
	const [releaseFiles, logs] = await Promise.all([
		openDir ? loadFileList(event.url, openDir.path) : none,
		tab === 'logs' ? appLogs(row, LOG_LINES, list).catch(() => null) : none
	]);
	return forReader(event, {
		unread: reads.error,
		memoryWarnPercent: getRules().appMemoryPercent,
		tab,
		files,
		configFiles: config,
		scripts,
		app: {
			id: row.id,
			name: row.name,
			port: row.port,
			user: row.user,
			dir: row.dir,
			nodeVersion: row.nodeVersion,
			phpVersion: phpVersionOf(row),
			nodeEnv: row.nodeEnv,
			execMode: row.execMode,
			instances: row.instances,
			currentRelease: row.currentRelease,
			process: p === undefined ? undefined : p === null ? null : summarizeProcess(p)
		},
		processes: (list ?? []).map((x) => ({
			name: entryName(row.id, x.name) ?? x.name,
			...summarizeProcess(x)
		})),
		writes,
		disk,
		sites:
			tab === 'overview'
				? listSites()
						.filter((s) => s.appId === row.id)
						.map(linkedSite)
				: [],
		source: !mayChange(event)
			? null
			: (sourceView(source) ?? archiveSource(row.currentRelease !== null)),
		accounts: tab === 'deploy' ? accountOptions() : [],
		recipe: {
			steps: tab === 'deploy' ? appRecipe(row) : [],
			revision: revisions.recipe,
			start: row.startAfterDeploy,
			startedWith: tab === 'deploy' ? lastStartedWith(row.id) : null,
			php: row.php !== null,
			backupBefore: row.backupBeforeDeploy,
			dbSteps:
				tab === 'deploy' ? databaseSteps(appRecipe(row), scripts ?? [], startsWithNpm(row)) : [],
			zeroDowntime: row.zeroDowntime,
			healthChecked: row.healthPath !== null
		} satisfies RecipeView,
		recovery: recoveryView(row.id),
		health: healthNote(row),
		lastCommit: tab === 'deploy' ? liveCommit(row.id, 'app') : null,
		hook: tab === 'deploy' ? hookView('app', row.id, event.url.origin) : null,
		releases:
			tab === 'releases'
				? deploys.map((d) => ({
						...deployView(d),
						dbChange: parseDbChange(d.dbChange),
						// folders that could not be listed are not folders that are gone
						onDisk: dirsUnread ? undefined : dirOf(d.releaseDir) !== undefined,
						bytes: dirOf(d.releaseDir)?.bytes ?? null,
						partial: dirOf(d.releaseDir)?.partial === true
					}))
				: [],
		cleanup:
			tab === 'releases'
				? {
						dirCount: releaseDirs.length,
						dirBytes: totalBytes(releaseDirs),
						failed: { records: counts.failed, bytes: totalBytes(releaseDirs, failedDirs) },
						cacheBytes,
						orphans: orphanDirs(
							releaseDirs,
							[...counts.knownDirs].map((releaseDir) => ({ releaseDir })),
							row.currentRelease
						)
					}
				: null,
		releaseOpen: openDir?.name ?? null,
		releaseFiles,
		logs,
		revisions,
		envText: tab === 'env' ? envToText(appEnv(row)) : '',
		...(tab === 'settings' ? await settingsPart(row) : NO_SETTINGS)
	});
};

export const actions: Actions = {
	egress: egressAction('app'),
	reach: reachAction('app'),
	update: updateAppAction,
	env: envAction,
	recipe: recipeAction,
	backupBefore: backupBeforeAction,
	zeroDowntime: zeroDowntimeAction,
	strictHealth: strictHealthAction,
	source: sourceAction,
	check: checkAction,
	deploy: deployAction,
	script: runScriptAction,
	rollback: rollbackAction,
	deleteRelease: deleteReleaseAction,
	deleteFailedReleases: deleteFailedReleasesAction,
	clearCache: clearCacheAction,
	deleteOrphanDirs: deleteOrphanDirsAction,
	process: processAction,
	flush: flushAction,
	persist: persistAction,
	delete: deleteAppAction,
	...deployHookActions('app', (event) => {
		const row = ownApp(event.params.id ?? '');
		return { id: row.id, source: appSource(row) };
	}),
	// the embedded file manager posts to fs_mkdir, fs_delete, … so they never collide with the app's
	...fileActions('fs_')
};
