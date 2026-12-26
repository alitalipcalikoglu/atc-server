import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { loadFileList } from '#lib/server/host/files-view.js';
import type { RequestHandler } from './$types';

/** GET /api/files/view?path=&sort=&order=&page=&hidden= — the listing an embedded file manager shows. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	return json((await loadFileList(event.url)) satisfies Replies['files/view']);
};
