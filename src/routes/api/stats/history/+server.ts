import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { historyPoints } from '#lib/server/host/monitor.js';
import { RANGE_VALUES } from '#lib/shared/stats.js';

const query = z.object({ range: z.enum(RANGE_VALUES).default('1h') }).strict();

export const GET: RequestHandler = ({ url }) => {
	const parsed = query.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) return json({ error: 'invalid range' }, { status: 400 });
	return json({
		range: parsed.data.range,
		points: historyPoints(parsed.data.range)
	} satisfies Replies['stats/history']);
};
