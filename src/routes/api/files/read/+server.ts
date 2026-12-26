import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import { auditRead } from '#lib/server/platform/action-kit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { readForEdit } from '#lib/server/host/file-edit.js';
import type { RequestHandler } from './$types';

/** GET /api/files/read?path= — a file as the editor shows it. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const file = await readForEdit(event.url.searchParams.get('path'));
	// its text left the server, as with a download
	if (file.state === 'text' && !file.loadError && !file.agentDown)
		auditRead(event, 'files.read', file.path);
	return json(file satisfies Replies['files/read']);
};
