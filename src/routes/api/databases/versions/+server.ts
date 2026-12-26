import type { Replies } from '#lib/api-replies.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { listImageVersions } from '#lib/server/docker/image-tags.js';
import { ENGINE_IDS, engineDefaultVersion, engineRepo } from '#lib/databases.js';
import type { RequestHandler } from './$types';

const engine = z.enum(ENGINE_IDS as [string, ...string[]]);

/** GET /api/databases/versions?engine=postgres — the engine's image versions for the create dialog. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = engine.safeParse(event.url.searchParams.get('engine') ?? '');
	if (!parsed.success) error(400, { message: 'invalid engine' });
	const id = parsed.data as (typeof ENGINE_IDS)[number];
	try {
		return json({
			versions: await listImageVersions(engineRepo(id)),
			default: engineDefaultVersion(id)
		} satisfies Replies['databases/versions']);
	} catch (e) {
		agentFailure(e);
	}
};
