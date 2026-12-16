import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { audit } from '#lib/server/audit.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { uploadFromBody, uploadQuery } from '#lib/server/files.js';
import { invalidateListings } from '#lib/server/files-view.js';

/**
 * PUT /api/files/upload?path=/abs/target[&overwrite=1] with the raw file as the body.
 * The body streams to the agent in 1 MiB chunks; nothing is buffered in the panel.
 */
export const PUT: RequestHandler = async (event) => {
	requireSudoApi(event);
	const q = uploadQuery.safeParse(Object.fromEntries(event.url.searchParams));
	if (!q.success) error(400, { message: 'invalid query' });
	const size = Number(event.request.headers.get('content-length'));
	if (!Number.isInteger(size) || size < 0) error(411, { message: 'content-length required' });
	if (!event.request.body) error(400, { message: 'empty body' });
	try {
		const written = await uploadFromBody(event.request.body, { ...q.data, size });
		invalidateListings();
		audit(
			event.locals.user!.username,
			'files.upload',
			q.data.path,
			{ size: written },
			event.getClientAddress()
		);
		return json({ ok: true, size: written });
	} catch (e) {
		if (e instanceof AgentError) error(e.code === 'conflict' ? 409 : 400, { message: e.message });
		throw e;
	}
};
