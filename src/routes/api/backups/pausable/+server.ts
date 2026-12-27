// A page of what can still be chosen to stop during a backup, for the add window as it is searched
// and scrolled.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { requireSudo } from '#lib/server/auth/guard.js';
import { pauseChoices } from '#lib/server/backup/backup-pause.js';
import { getPlan } from '#lib/server/backup/backup-selection.js';
import { PAUSE_KINDS, pausePage } from '#lib/backups.js';

const query = z
	.object({
		q: z.string().max(100).default(''),
		kind: z.enum(PAUSE_KINDS).optional(),
		offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
	})
	.strict();

export const GET: RequestHandler = (event) => {
	requireSudo(event);
	const parsed = query.safeParse(Object.fromEntries(event.url.searchParams));
	if (!parsed.success) error(400, { message: 'invalid query' });
	const { q, kind, offset } = parsed.data;
	return json(
		pausePage(pauseChoices(), getPlan().pause, {
			q,
			kind: kind ?? null,
			offset
		}) satisfies Replies['backups/pausable']
	);
};
