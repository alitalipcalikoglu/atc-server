import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { errText } from '#lib/server/platform/error-text.js';
import { partsOf } from '#lib/server/servers/parts.js';
import { getServer } from '#lib/server/servers/servers.js';
import { PART_KINDS } from '#lib/servers.js';
import type { RequestHandler } from './$types';

const asked = z.object({ id: z.string().uuid(), kind: z.enum(PART_KINDS) }).strict();

/** GET /api/servers/{id}/{kind}: the apps, containers or services of another server, as it says now. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const { data } = asked.safeParse(event.params);
	const row = data && getServer(data.id);
	const said: Replies['servers/parts'] = row
		? await partsOf(row, data.kind).then(
				(parts) => ({ parts }),
				(e: unknown) => ({ error: errText(e) })
			)
		: { error: m.servers_error_gone() };
	return json(said);
};
