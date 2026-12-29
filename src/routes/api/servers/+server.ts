import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { mayChange } from '#lib/server/auth/access.js';
import { forReader } from '#lib/server/auth/reader.js';
import { serverViews } from '#lib/server/servers/servers.js';
import type { RequestHandler } from './$types';

/** GET /api/servers: this server and the watched ones, for the window over any page. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	return json(
		forReader(event, { servers: await serverViews(mayChange(event)) }) satisfies Replies['servers']
	);
};
