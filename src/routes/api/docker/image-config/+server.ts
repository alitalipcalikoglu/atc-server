import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { IMAGE_REF } from '#lib/docker.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { imageInfo } from '#lib/server/image-info.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { RequestHandler } from './$types';

const ref = z.string().trim().regex(IMAGE_REF);

/** GET /api/docker/image-config?image=postgres:18 — whether an image runs here and values that fit this server. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = ref.safeParse(event.url.searchParams.get('image') ?? '');
	if (!parsed.success) error(400, { message: 'invalid image' });
	try {
		return json(await imageInfo(parsed.data));
	} catch (e) {
		const missing = e instanceof AgentError && e.code === 'not_found';
		error(missing ? 404 : 502, { message: e instanceof Error ? e.message : 'image config failed' });
	}
};
