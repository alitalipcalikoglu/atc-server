import type { Replies } from '#lib/api-replies.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { cleanableVolumes } from '#lib/server/docker/docker-view.js';
import type { RequestHandler } from './$types';

/**
 * GET /api/docker/prune/volumes — the volumes a clean-up may take. Their files are looked into, which can
 * take most of a minute: it ends when the window that asked is closed.
 */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	try {
		return json(
			(await cleanableVolumes(
				undefined,
				event.request.signal
			)) satisfies Replies['docker/prune/volumes']
		);
	} catch (e) {
		agentFailure(e);
	}
};
