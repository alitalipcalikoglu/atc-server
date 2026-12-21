import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { searchList } from '#lib/server/search.js';
import type { RequestHandler } from './$types';

/** GET /api/search — the names the search window (Ctrl+K) looks through. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	return json({ items: await searchList() });
};
