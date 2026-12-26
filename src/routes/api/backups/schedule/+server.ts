// The next times a cron expression fires, for the schedule form while it is being edited: cron
// runs on the server's clock and time zone, so the browser asks instead of working it out itself.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { upcoming } from '#lib/server/backup/backup-view.js';
import { isValidCron } from '#lib/server/platform/cron.js';

const query = z
	.object({ cron: z.string().max(200), count: z.coerce.number().int().min(1).max(5).default(2) })
	.strict();

export const GET: RequestHandler = ({ url }) => {
	const parsed = query.safeParse(Object.fromEntries(url.searchParams));
	if (!parsed.success) error(400, { message: 'invalid query' });
	const { cron, count } = parsed.data;
	if (!isValidCron(cron))
		return json({ valid: false, runs: [] } satisfies Replies['backups/schedule']);
	return json({ valid: true, runs: upcoming(cron, count) } satisfies Replies['backups/schedule']);
};
