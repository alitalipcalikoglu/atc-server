import { agentFailure } from '#lib/server/platform/failure.js';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { auditRead } from '#lib/server/platform/action-kit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { agent } from '#lib/server/agent/client.js';
import { downloadStream, drawnInline, fileHeaders, pathParam } from '#lib/server/host/files.js';

/** GET /api/files/download?path=/abs/file[&inline=1] — streams a file through the agent. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const parsed = pathParam.safeParse(event.url.searchParams.get('path'));
	if (!parsed.success) error(400, { message: 'invalid path' });
	const path = parsed.data;
	// not there is 404; a busy or stopped agent says so instead (audit 2026-12-23)
	const st = await agent.call('fs.stat', { path }).catch(agentFailure);
	if (st.type !== 'file') error(400, { message: 'not a file' });
	const inline = event.url.searchParams.get('inline') === '1';
	// a picture drawn in the page is read over and over; a file that leaves the server is noted.
	// By what is sent, not by what was asked: `inline=1` on any other file still sends it as a file
	// (audit 2026-12-23: it left without a line in the audit log)
	if (!drawnInline(path, inline)) auditRead(event, 'files.download', path);
	return new Response(downloadStream(path, { size: st.size }), {
		headers: {
			...fileHeaders(path, inline),
			'content-length': String(st.size)
		}
	});
};
