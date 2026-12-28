import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { auditedApi } from '#lib/server/platform/action-kit.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { touching, uploadFromBody, uploadQuery } from '#lib/server/host/files.js';
import { invalidateListings } from '#lib/server/host/files-view.js';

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
		const body = event.request.body;
		const written = await auditedApi(event, 'files.upload', q.data.path, async () => {
			const bytes = await touching([q.data.path], () => uploadFromBody(body, { ...q.data, size }), {
				long: true
			});
			return { answer: bytes, detail: { size: bytes } };
		});
		invalidateListings();
		return json({ ok: true, size: written });
	} catch (e) {
		if (e instanceof AgentError) agentFailure(e, e.message, 400);
		throw e;
	}
};
