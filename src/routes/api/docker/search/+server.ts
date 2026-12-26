import type { Replies } from '#lib/api-replies.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { searchImages } from '#lib/server/docker/docker.js';
import type { RequestHandler } from './$types';

const term = z.string().trim().min(1).max(200);

/** GET /api/docker/search?q=nginx — Docker Hub hits for the pull dialog's picker. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = term.safeParse(event.url.searchParams.get('q') ?? '');
	if (!parsed.success) error(400, { message: 'invalid term' });
	try {
		return json({ images: await searchImages(parsed.data) } satisfies Replies['docker/search']);
	} catch (e) {
		agentFailure(e);
	}
};
