import type { Replies } from '#lib/api-replies.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { pruneImpact } from '#lib/server/docker/docker-view.js';
import type { RequestHandler } from './$types';

/** GET /api/docker/prune — what each clean-up would delete now, but for the volumes. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	try {
		return json((await pruneImpact()).impact satisfies Replies['docker/prune']);
	} catch (e) {
		agentFailure(e);
	}
};
