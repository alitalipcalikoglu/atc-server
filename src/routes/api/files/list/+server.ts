import { agentFailure } from '#lib/server/platform/failure.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { pathParam } from '#lib/server/host/files.js';

/** GET /api/files/list?path=/abs/dir — name, path and type of each entry, for in-page pickers. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = pathParam.safeParse(event.url.searchParams.get('path') ?? '/');
	if (!parsed.success) error(400, { message: 'invalid path' });
	const path = parsed.data;
	try {
		const { entries } = await agent.call('fs.list', { path, hidden: false });
		return json({
			path,
			entries: entries
				.filter((e) => e.type === 'dir' || e.type === 'file')
				.map((e) => ({ name: e.name, path: e.path, type: e.type }))
		});
	} catch (e) {
		// a busy or stopped agent is not "no such folder" (audit 2026-12-23)
		agentFailure(e);
	}
};
