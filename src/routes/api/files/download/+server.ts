import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { contentDisposition, downloadStream, mimeFor, pathParam } from '#lib/server/files.js';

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
	return new Response(downloadStream(path), {
		headers: {
			'content-type': inline ? mimeFor(path) : 'application/octet-stream',
			'content-length': String(st.size),
			'content-disposition': contentDisposition(path, inline),
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};
