// The next page of fail2ban's banned addresses, for the list on the security page as it is scrolled.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { requireSudo } from '#lib/server/auth/guard.js';
import { fail2banStatus } from '#lib/server/security/security.js';
import { bansPage } from '#lib/security.js';

const query = z
	.object({
		q: z.string().max(100).default(''),
		offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
	})
	.strict();

export const GET: RequestHandler = async (event) => {
	requireSudo(event);
	const parsed = query.safeParse(Object.fromEntries(event.url.searchParams));
	if (!parsed.success) error(400, { message: 'invalid query' });
	const status = await fail2banStatus();
	return json(
		bansPage(status.jails, parsed.data.q, parsed.data.offset) satisfies Replies['security/bans']
	);
};
