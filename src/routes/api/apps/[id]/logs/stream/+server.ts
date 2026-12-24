// Server-sent events: new stdout/stderr lines of one app's pm2 process.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { followAppLogs } from '#lib/server/app-runtime.js';
import { getApp } from '#lib/server/apps.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { sseResponse } from '#lib/server/sse.js';

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const row = getApp(event.params.id);
	if (!row) error(404, 'not found');
	return sseResponse(event.request, ({ send, close }) =>
		followAppLogs(
			row,
			(line) => send('log', line),
			// pm2 went away or the agent restarted: said, and the stream ends with it
			(end) => {
				send('end', end);
				close();
			}
		)
	);
};
