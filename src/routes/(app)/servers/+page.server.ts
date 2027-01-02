import {
	serverCheckAction,
	serverPartAction,
	serverRemoveAction,
	serverSaveAction,
	serverUpdateAction
} from '#lib/server/servers/server-actions.js';
import { serverInstallAction, serverSetupKeyAction } from '#lib/server/servers/install-actions.js';
import { toWindow } from '#lib/server/platform/tool-window.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => toWindow(event, 'servers');

export const actions: Actions = {
	save: serverSaveAction,
	remove: serverRemoveAction,
	check: serverCheckAction,
	rollout: serverUpdateAction,
	part: serverPartAction,
	install: serverInstallAction,
	setupKey: serverSetupKeyAction
};
