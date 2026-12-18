import { json } from '@sveltejs/kit';
import { readCapped, receiveHook } from '#lib/server/deploy-hooks.js';
import type { RequestHandler } from './$types';

// Push notifications from GitHub, Gitea/Forgejo or GitLab; authenticated by the signature, not a
// session (src/lib/server/security/routes.ts lists the prefix as public).
export const POST: RequestHandler = async ({ params, request, getClientAddress }) => {
	if (!/^[A-Za-z0-9_-]{16,64}$/.test(params.id))
		return json({ error: 'invalid signature' }, { status: 401 });
	const body = await readCapped(request);
	if (body === null) return json({ error: 'payload too large' }, { status: 413 });
	const reply = receiveHook(params.id, request.headers, body, getClientAddress());
	return json(reply.body, { status: reply.status });
};
