import { forReader } from '#lib/server/auth/reader.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { mayChange } from '#lib/server/auth/access.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	monitorCreateAction,
	monitorDeleteAction,
	monitorRunAction,
	monitorSaveAction,
	monitorToggleAction,
	uptimeTargets,
	uptimeViews
} from '#lib/server/uptime/uptime-actions.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => {
	event.depends(REFRESH.uptime);
	requireSudo(event);
	const checks = uptimeViews();
	// a watched address may carry a key of its own
	const shown = mayChange(event)
		? checks
		: checks.map((c) => {
				const url = c.url.split('?')[0] ?? '';
				return { ...c, keyword: null, url, name: c.name === c.url ? url : c.name };
			});
	return forReader(event, {
		checks: shown,
		targets: uptimeTargets(),
		keepDays: getMaintenance().uptimeDays
	});
};

export const actions: Actions = {
	create: monitorCreateAction,
	save: monitorSaveAction,
	run: monitorRunAction,
	toggle: monitorToggleAction,
	delete: monitorDeleteAction
};
