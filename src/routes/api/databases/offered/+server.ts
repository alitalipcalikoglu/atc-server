import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { errText } from '#lib/server/platform/error-text.js';
import { getServer } from '#lib/server/servers/servers.js';
import { offeredBy } from '#lib/server/standby/link.js';
import type { RequestHandler } from './$types';

/** GET /api/databases/offered?server=: the databases of another server a copy can be kept of. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const { data } = z.string().uuid().safeParse(event.url.searchParams.get('server'));
	const row = data && getServer(data);
	const said: Replies['databases/offered'] = row
		? await offeredBy(row).then(
				(databases) => ({ databases }),
				(e: unknown) => ({ error: errText(e) })
			)
		: { error: m.servers_error_gone() };
	return json(said);
};
