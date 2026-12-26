// "Yenile" of a card: drops the server caches of the card's refresh scope so the page data the
// client reloads next is fetched from the source. Auth comes from the hooks like every /api route;
// the session cookie is SameSite, so a cross-site page cannot post here.
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { bustScope } from '#lib/server/platform/cache.js';

const body = z
	.object({
		scope: z.enum(Object.keys(REFRESH) as [keyof typeof REFRESH, ...(keyof typeof REFRESH)[]])
	})
	.strict();

export const POST: RequestHandler = async ({ request }) => {
	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, { message: 'invalid scope' });
	return json({ busted: bustScope(parsed.data.scope) });
};
