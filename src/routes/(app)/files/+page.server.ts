import { requireSudo } from '#lib/server/auth/guard.js';
import { fileActions } from '#lib/server/file-actions.js';
import { loadFileList } from '#lib/server/files-view.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = (event) => {
	event.depends(REFRESH.files);
	requireSudo(event);
	return loadFileList(event.url);
};

export const actions: Actions = fileActions();
