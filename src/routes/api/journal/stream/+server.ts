// Server-sent events: new journal entries as they are written, optionally for one unit/priority.
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { sseResponse } from '#lib/server/platform/sse.js';
import { followJournal } from '#lib/server/host/system.js';
import { unitName } from '#lib/shared/agent/ops.js';

const query = z
	.object({
		unit: unitName.optional(),
		priority: z.coerce.number().int().min(0).max(7).optional(),
		cursor: z.string().max(512).optional()
	})
	.strict();

export const GET: RequestHandler = ({ request, url }) => {
	const raw = Object.fromEntries(
		[...url.searchParams].filter(([, v]) => v !== '').map(([k, v]) => [k, v])
	);
	const parsed = query.safeParse(raw);
	if (!parsed.success) error(400, 'invalid query');
	const { unit, priority, cursor } = parsed.data;
	return sseResponse(request, ({ send, close }) => {
		const stop = followJournal(
			{
				...(unit ? { unit } : {}),
				...(priority !== undefined ? { priority } : {}),
				...(cursor ? { afterCursor: cursor } : {})
			},
			(entry) => send('entry', entry),
			// journalctl ended or the agent restarted: said, and the stream ends with it
			(end) => {
				send('end', end);
				close();
			}
		);
		return stop;
	});
};
