// Server-sent events: new output lines of one container.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { followContainerLogs } from '#lib/server/docker/docker.js';
import { sseResponse } from '#lib/server/platform/sse.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	if (!ID.test(event.params.id)) error(400, 'invalid id');
	return sseResponse(event.request, ({ send, close }) =>
		followContainerLogs(
			event.params.id,
			(line) => send('log', line),
			// the container stopped or the agent restarted: said, and the stream ends with it
			(end) => {
				send('end', end);
				close();
			}
		)
	);
};
