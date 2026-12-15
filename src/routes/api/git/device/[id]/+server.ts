// GET /api/git/device/<session>: state of a running OAuth device flow (polled by the add dialog).
import { json, error, type RequestHandler } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getDeviceSession } from '#lib/server/git-accounts.js';

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const s = getDeviceSession(event.params.id ?? '');
	if (!s) error(404, 'no such session');
	return json({ status: s.status, accountId: s.accountId, error: s.error, expiresAt: s.expiresAt });
};
