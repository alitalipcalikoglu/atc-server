// Server-sent events for one job: replays the retained lines, follows, then sends `end`.
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { observeJob } from '#lib/server/platform/jobs.js';
import { sseResponse } from '#lib/server/platform/sse.js';

const ID = /^[0-9a-f-]{36}$/;

export const GET: RequestHandler = ({ request, params }) => {
	if (!ID.test(params.id)) error(400, 'invalid job id');
	return sseResponse(request, ({ send, replay, close }) => {
		const stop = observeJob(
			params.id,
			(e) => {
				if (e.type === 'line') send('line', e.line);
				else {
					const { status, result, error, notReady, warnings } = e;
					send('end', { status, result, error, notReady, warnings });
					// let the client read `end` before the stream closes
					setTimeout(close, 50);
				}
			},
			// the lines kept so far go out as the client reads them, however many they are
			(lines) => replay(lines.map((line) => ['line', line] as const))
		);
		if (!stop) {
			send('end', {
				status: 'failed',
				result: null,
				error: 'not_found',
				notReady: [],
				warnings: []
			});
			setTimeout(close, 50);
			return () => {};
		}
		return stop;
	});
};
