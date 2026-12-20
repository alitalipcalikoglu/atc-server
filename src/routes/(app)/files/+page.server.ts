import { fileActions } from '#lib/server/file-actions.js';
import { saveFileAction } from '#lib/server/file-edit.js';
import { toWindow } from '#lib/server/tool-window.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => toWindow(event, 'files');

export const actions: Actions = { ...fileActions(), save: saveFileAction };
