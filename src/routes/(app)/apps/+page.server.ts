import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	createAppAction,
	deleteAppAction,
	installRuntimeAction,
	processAction,
	removeRuntimeAction,
	resolveRuntimeAction
} from '#lib/server/app-actions.js';
import {
	appProcesses,
	listRuntimes,
	summarizeProcess,
	type Runtime
} from '#lib/server/app-runtime.js';
import { listApps } from '#lib/server/apps.js';
import { runtimeUsage, type ProcessSummary } from '#lib/apps.js';
import type { Actions, PageServerLoad } from './$types';

const TABS = ['apps', 'runtimes'] as const;

export const load: PageServerLoad = async (event) => {
	requireSudo(event);
	const tab = z
		.enum(TABS)
		.catch('apps')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const rows = listApps();
	// a pm2 that cannot be asked leaves the status "unknown" instead of failing the page
	const processes = await appProcesses(rows.map((a) => a.id)).catch(() => null);
	const runtimes: Runtime[] = await listRuntimes().catch(() => []);
	const usage = runtimeUsage(rows);
	return {
		tab,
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
				execMode: a.execMode,
				instances: a.instances,
				process
			};
		}),
		runtimes: runtimes.map((r) => ({
			version: r.version,
			path: r.path,
			usedBy: usage[r.version] ?? 0
		}))
	};
};

export const actions: Actions = {
	create: createAppAction,
	process: processAction,
	delete: deleteAppAction,
	resolve: resolveRuntimeAction,
	install: installRuntimeAction,
	remove: removeRuntimeAction
};
