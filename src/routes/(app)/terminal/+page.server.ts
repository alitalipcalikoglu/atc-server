import { closeAllSessionsAction, closeSessionAction } from '#lib/server/host/terminal-actions.js';
import { toWindow } from '#lib/server/platform/tool-window.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => toWindow(event, 'terminal');

export const actions: Actions = { close: closeSessionAction, closeAll: closeAllSessionsAction };
