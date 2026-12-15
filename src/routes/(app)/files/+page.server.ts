import { requireSudo } from '#lib/server/auth/guard.js';
import { fileActions } from '#lib/server/file-actions.js';
import { loadFileList } from '#lib/server/files-view.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = (event) => {
	requireSudo(event);
	return loadFileList(event.url);
};

export const actions: Actions = fileActions();
