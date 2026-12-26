import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { networkNames } from '#lib/server/docker/docker.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import type { RequestHandler } from './$types';

/**
 * GET /api/docker/networks — the names of the networks, for the network picker of the container
 * form. The container page asks when its edit window opens: read with the page, they were read on
 * every tab and every reload of it for a window that is seldom opened (audit 2026-12-23).
 */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	try {
		return json({ networks: await networkNames() } satisfies Replies['docker/networks']);
	} catch (e) {
		agentFailure(e);
	}
};
