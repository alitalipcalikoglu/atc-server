// GET /api/git/device/<session>: state of a running OAuth device flow (polled by the add dialog).
// DELETE: the dialog was closed; the server stops asking GitHub for this attempt.
import type { Replies } from '#lib/api-replies.js';
import { json, error, type RequestHandler } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { cancelDeviceFlow, getDeviceSession } from '#lib/server/git/git-accounts.js';

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const s = getDeviceSession(event.params.id ?? '');
	if (!s) error(404, 'no such session');
	return json({
		status: s.status,
		accountId: s.accountId,
		error: s.error,
		expiresAt: s.expiresAt
	} satisfies Replies['git/device']);
};

export const DELETE: RequestHandler = (event) => {
	requireSudoApi(event);
	// one that ended or is not known is gone already: closing a dialog is never an error
	cancelDeviceFlow(event.params.id ?? '');
	return json({ ok: true });
};
