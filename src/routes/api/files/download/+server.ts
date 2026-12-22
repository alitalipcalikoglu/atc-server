import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { auditRead } from '#lib/server/action-kit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { downloadStream, fileHeaders, pathParam } from '#lib/server/files.js';

/** GET /api/files/download?path=/abs/file[&inline=1] — streams a file through the agent. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = pathParam.safeParse(event.url.searchParams.get('path'));
	if (!parsed.success) error(400, { message: 'invalid path' });
	const path = parsed.data;
	const st = await agent.call('fs.stat', { path }).catch(() => null);
	if (!st) error(404, { message: 'not found' });
	if (st.type !== 'file') error(400, { message: 'not a file' });
	const inline = event.url.searchParams.get('inline') === '1';
	// a file shown in the page is read over and over; one that leaves the server is noted
	if (!inline) auditRead(event, 'files.download', path);
	return new Response(downloadStream(path, { size: st.size }), {
		headers: {
			...fileHeaders(path, inline),
			'content-length': String(st.size)
		}
	});
};
