import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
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
	return { checks: uptimeViews(), targets: uptimeTargets(), keepDays: getMaintenance().uptimeDays };
};

export const actions: Actions = {
	create: monitorCreateAction,
	save: monitorSaveAction,
	run: monitorRunAction,
	toggle: monitorToggleAction,
	delete: monitorDeleteAction
};
