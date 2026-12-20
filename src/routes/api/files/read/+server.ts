import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { readForEdit } from '#lib/server/file-edit.js';
import type { RequestHandler } from './$types';

/** GET /api/files/read?path= — a file as the editor shows it. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	return json(await readForEdit(event.url.searchParams.get('path')));
};
