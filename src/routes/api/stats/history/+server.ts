import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { history, RANGES } from '#lib/server/metrics.js';

const query = z.object({ range: z.enum(RANGES).default('1h') });

export const GET: RequestHandler = ({ url }) => {
	const parsed = query.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) return json({ error: 'invalid range' }, { status: 400 });
	return json({ range: parsed.data.range, points: history(parsed.data.range) });
};
