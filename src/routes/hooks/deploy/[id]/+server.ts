import { json } from '@sveltejs/kit';
import { answerHook } from '#lib/server/apps/deploy-hook-answer.js';
import type { RequestHandler } from './$types';

// Push notifications from GitHub, Gitea/Forgejo or GitLab; authenticated by the signature, not a
// session (src/lib/server/platform/routes.ts lists the prefix as public).
export const POST: RequestHandler = async ({ params, request, getClientAddress }) => {
	if (!/^[A-Za-z0-9_-]{16,64}$/.test(params.id))
		return json({ error: 'invalid signature' }, { status: 401 });
	const reply = await answerHook(params.id, request, getClientAddress());
	const wait = reply.status === 429 ? reply.body.retryAfter : undefined;
	return json(reply.body, {
		status: reply.status,
		headers: typeof wait === 'number' ? { 'retry-after': String(Math.ceil(wait)) } : undefined
	});
};
