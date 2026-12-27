import { requireSudo } from '#lib/server/auth/guard.js';
import {
	serverCheckAction,
	serverRemoveAction,
	serverSaveAction
} from '#lib/server/servers/server-actions.js';
import { serverInstallAction, serverSetupKeyAction } from '#lib/server/servers/install-actions.js';
import { serverViews } from '#lib/server/servers/servers.js';
import { REFRESH } from '#lib/refresh.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.servers);
	requireSudo(event);
	return { servers: await serverViews() };
};

export const actions: Actions = {
	save: serverSaveAction,
	remove: serverRemoveAction,
	check: serverCheckAction,
	install: serverInstallAction,
	setupKey: serverSetupKeyAction
};
