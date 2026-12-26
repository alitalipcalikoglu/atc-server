import type { Replies } from '#lib/api-replies.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { HUB_REPO } from '#lib/docker.js';
import { listImageTags } from '#lib/server/docker/docker.js';
import type { RequestHandler } from './$types';

const repo = z.string().trim().min(2).max(200).regex(HUB_REPO);

/** GET /api/docker/tags?image=nginx — Docker Hub tags of one repository for the version picker. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = repo.safeParse(event.url.searchParams.get('image') ?? '');
	if (!parsed.success) error(400, { message: 'invalid repository' });
	try {
		return json({ tags: await listImageTags(parsed.data) } satisfies Replies['docker/tags']);
	} catch (e) {
		agentFailure(e);
	}
};
