import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { HOME_PARTS } from '#lib/home-parts.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { homePart } from '#lib/server/panel/home-parts.js';
import type { RequestHandler } from './$types';

/** GET /api/home/<part> — what one window of the panel home shows, asked for when it opens. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const part = z.enum(HOME_PARTS).safeParse(event.params.part);
	if (!part.success) error(404, { message: 'not found' });
	try {
		return json(await homePart(part.data), { headers: { 'Cache-Control': 'no-store' } });
	} catch (e) {
		agentFailure(e);
	}
};
