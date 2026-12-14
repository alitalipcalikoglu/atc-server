// Called by server/index.mjs for WebSocket upgrades: the session cookie must be valid and sudo mode active.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { sudoActive } from '#lib/server/auth/sessions.js';

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user || !locals.session) return json({ error: 'unauthorized' }, { status: 401 });
	if (!sudoActive(locals.session)) return json({ error: 'sudo required' }, { status: 403 });
	return json({ ok: true, username: locals.user.username, sessionId: locals.session.id });
};
