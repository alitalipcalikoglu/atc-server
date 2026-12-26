// Server-sent events: new stdout/stderr lines of one app's pm2 process.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { appLogs, followAppLogs } from '#lib/server/apps/app-runtime.js';
import { getApp } from '#lib/server/apps/apps.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { sseResponse } from '#lib/server/platform/sse.js';
import { replayThenFollow } from '#lib/server/platform/log-replay.js';

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const row = getApp(event.params.id);
	if (!row) error(404, 'not found');
	return sseResponse(event.request, ({ send, close }) =>
		replayThenFollow(
			() => appLogs(row),
			(line) => send('log', line),
			() =>
				followAppLogs(
					row,
					(line) => send('log', line),
					// pm2 went away or the agent restarted: said, and the stream ends with it
					(end) => {
						send('end', end);
						close();
					}
				)
		)
	);
};
