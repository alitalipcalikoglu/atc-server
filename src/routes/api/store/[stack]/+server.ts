import { error, json } from '@sveltejs/kit';
import type { Replies } from '#lib/api-replies.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { installFacts } from '#lib/server/store/facts.js';
import { getInstall } from '#lib/server/store/store.js';
import type { RequestHandler } from './$types';

/** How one installed app stands: containers, health, its page and its address, each asked now. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getInstall(event.params.stack);
	if (!row) error(404, 'unknown app');
	return json((await installFacts(row)) satisfies Replies['store/state']);
};
