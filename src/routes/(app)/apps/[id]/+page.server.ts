import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	checkAction,
	deleteAppAction,
	deployAction,
	envAction,
	flushAction,
	ownApp,
	processAction,
	recipeAction,
	rollbackAction,
	sourceAction,
	updateAppAction
} from '#lib/server/app-actions.js';
import {
	aggregateProcesses,
	appLogs,
	appProcessList,
	entryName,
	listRuntimes,
	summarizeProcess
} from '#lib/server/app-runtime.js';
import { appEnv, appRecipe, appSource, envToText, listDeploys } from '#lib/server/apps.js';
import { fileActions } from '#lib/server/file-actions.js';
import { configFiles, loadFileList } from '#lib/server/files-view.js';
import { registerKeyAction } from '#lib/server/git-account-actions.js';
import { listSites, parseDomains } from '#lib/server/sites.js';
import { joinArgs, memoryToMb } from '#lib/apps.js';
import type { Actions, PageServerLoad } from './$types';

const TABS = ['overview', 'deploy', 'releases', 'logs', 'env', 'files', 'settings'] as const;
/** The log dialog shows the end of a long log; the full text stays in the database. */
const LOG_TAIL = 32 * 1024;
const LOG_LINES = 200;

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const tab = z
		.enum(TABS)
		.catch('overview')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const list = await appProcessList(row).catch(() => undefined);
	const p = list === undefined ? undefined : aggregateProcesses(list);
	const source = appSource(row);
	const deploys =
		tab === 'releases' || tab === 'deploy' ? listDeploys(row.id, 20, undefined, 'app') : [];
	const logs = tab === 'logs' ? await appLogs(row, LOG_LINES).catch(() => null) : null;
	// the Files tab browses the app directory only; the shortcuts read the current release
	const files = tab === 'files' ? await loadFileList(event.url, row.dir) : null;
	const config = tab === 'files' && row.currentRelease ? await configFiles(row.currentRelease) : [];
	return {
		tab,
		files,
		configFiles: config,
		app: {
			id: row.id,
			name: row.name,
			port: row.port,
			user: row.user,
			dir: row.dir,
			nodeVersion: row.nodeVersion,
			execMode: row.execMode,
			instances: row.instances,
			currentRelease: row.currentRelease,
			process: p === undefined ? undefined : p === null ? null : summarizeProcess(p)
		},
		processes: (list ?? []).map((x) => ({
			name: entryName(row.id, x.name) ?? x.name,
			...summarizeProcess(x)
		})),
		sites:
			tab === 'overview'
				? listSites()
						.filter((s) => s.appId === row.id)
						.map((s) => ({ id: s.id, name: s.name, domains: parseDomains(s), enabled: s.enabled }))
				: [],
		source:
			source.kind === 'git'
				? {
						kind: 'git' as const,
						url: source.url,
						branch: source.branch,
						publicKey: source.publicKey ?? '',
						repo: source.accountId ? (source.repo ?? null) : null,
						keyRegistered: source.deployKeyId !== undefined
					}
				: { kind: 'archive' as const },
		recipe: tab === 'deploy' ? appRecipe(row) : [],
		lastCommit: deploys.find((d) => d.status === 'ok' && d.commit)?.commit ?? null,
		releases:
			tab === 'releases'
				? deploys.map((d) => ({
						id: d.id,
						kind: d.kind,
						status: d.status,
						actor: d.actor,
						startedAt: d.startedAt,
						finishedAt: d.finishedAt,
						releaseDir: d.releaseDir,
						commit: d.commit,
						error: d.error,
						log: d.log.length > LOG_TAIL ? d.log.slice(-LOG_TAIL) : d.log
					}))
				: [],
		logs,
		envText: tab === 'env' ? envToText(appEnv(row)) : '',
		settings:
			tab === 'settings'
				? {
						name: row.name,
						accountId: '',
						repo: '',
						script: row.script,
						args: joinArgs(JSON.parse(row.args) as string[]),
						nodeVersion: row.nodeVersion ?? '',
						instances: String(row.instances),
						execMode: row.execMode,
						healthPath: row.healthPath ?? '',
						healthTimeoutSec: String(Math.round(row.healthTimeoutMs / 1000)),
						maxMemoryMb: memoryToMb(row.maxMemory)
					}
				: null,
		runtimes: tab === 'settings' ? (await listRuntimes().catch(() => [])).map((r) => r.version) : []
	};
};

export const actions: Actions = {
	update: updateAppAction,
	env: envAction,
	recipe: recipeAction,
	source: sourceAction,
	check: checkAction,
	deploy: deployAction,
	rollback: rollbackAction,
	process: processAction,
	flush: flushAction,
	delete: deleteAppAction,
	registerKey: registerKeyAction,
	// the embedded file manager posts to fs_mkdir, fs_delete, … so they never collide with the app's
	...fileActions('fs_')
};
