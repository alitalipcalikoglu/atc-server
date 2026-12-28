import { forReader } from '#lib/server/auth/reader.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { quotaStatus } from '#lib/server/host/disk-quota.js';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	createAppAction,
	inspectAction,
	deleteAppAction,
	processAction
} from '#lib/server/apps/app-actions.js';
import {
	installPhpAction,
	installRuntimeAction,
	removePhpAction,
	removeRuntimeAction,
	resolveRuntimeAction
} from '#lib/server/apps/runtime-actions.js';
import {
	appProcesses,
	listRuntimes,
	newerRuntimes,
	summarizeProcess,
	type Runtime
} from '#lib/server/apps/app-runtime.js';
import { wordpressDatabases } from '#lib/server/apps/wordpress.js';
import { phpVersionOf, phpVersions } from '#lib/server/apps/php-runtimes.js';
import { listApps, listedSource } from '#lib/server/apps/apps.js';
import {
	addGitAccountAction,
	countByAccount,
	deviceStartAction,
	recheckGitAccountAction,
	removeGitAccountAction
} from '#lib/server/git/git-account-actions.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { listGitAccounts, summarizeAccount } from '#lib/server/git/git-accounts.js';
import { healthNote, runtimeUsage, type ProcessSummary } from '#lib/apps.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['apps', 'accounts', 'runtimes'] as const;

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.apps);
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('apps')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const rows = listApps();
	// only the apps tab asks pm2 (a pm2 that cannot be asked leaves the status "unknown" instead of
	// failing the page); the runtime list feeds the runtimes tab and the create form's version picker
	const reads = pageReads('apps');
	const [processes, runtimes, quota, php] = await Promise.all([
		tab === 'apps' ? appProcesses(rows.map((a) => a.id)).catch(() => null) : null,
		tab === 'accounts' ? ([] as Runtime[]) : reads.or(listRuntimes(), [] as Runtime[], 'runtimes'),
		// the create form offers to turn disk limits on when they are off
		tab === 'apps' ? quotaStatus().catch(() => null) : null,
		tab === 'accounts' ? [] : reads.or(phpVersions(), [], 'php versions')
	]);
	const usage = runtimeUsage(rows);
	const newer = newerRuntimes();
	const accounts = listGitAccounts();
	const usedBy =
		tab === 'accounts' ? countByAccount([...rows, ...listSites()].map(listedSource)) : null;
	return forReader(event, {
		unread: reads.error,
		quota,
		tab,
		accounts: accounts.map((a) => ({
			...summarizeAccount(a),
			apps: usedBy?.get(a.id) ?? 0
		})),
		apps: rows.map((a) => {
			const p = processes?.get(a.id);
			const process: ProcessSummary | null | undefined =
				processes === null ? undefined : p ? summarizeProcess(p) : null;
			return {
				id: a.id,
				name: a.name,
				port: a.port,
				user: a.user,
				dir: a.dir,
				nodeVersion: a.nodeVersion,
				phpVersion: phpVersionOf(a),
				execMode: a.execMode,
				instances: a.instances,
				health: healthNote(a),
				process
			};
		}),
		php,
		databases: tab === 'apps' ? wordpressDatabases() : [],
		runtimes: runtimes.map((r) => ({
			version: r.version,
			path: r.path,
			usedBy: usage[r.version] ?? 0,
			newer: newer[r.version] ?? null
		}))
	});
};

export const actions: Actions = {
	create: createAppAction,
	inspect: inspectAction,
	process: processAction,
	delete: deleteAppAction,
	resolve: resolveRuntimeAction,
	install: installRuntimeAction,
	remove: removeRuntimeAction,
	phpInstall: installPhpAction,
	phpRemove: removePhpAction,
	addAccount: addGitAccountAction,
	deviceStart: deviceStartAction,
	recheckAccount: recheckGitAccountAction,
	removeAccount: removeGitAccountAction
};
