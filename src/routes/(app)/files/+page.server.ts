import { fileActions } from '#lib/server/host/file-actions.js';
import { saveFileAction } from '#lib/server/host/file-edit.js';
import { toWindow } from '#lib/server/platform/tool-window.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => toWindow(event, 'files');

export const actions: Actions = { ...fileActions(), save: saveFileAction };
