import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { searchFound } from '#lib/server/panel/search.js';
import type { RequestHandler } from './$types';

const query = z.string().max(200).default('');

/** GET /api/search?q= — what the search window (Ctrl+K) finds, a few of each kind. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const q = query.safeParse(event.url.searchParams.get('q') ?? undefined);
	return json({ items: await searchFound(q.success ? q.data : '') } satisfies Replies['search']);
};
