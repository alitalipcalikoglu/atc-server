// Server-sent events: the latest resource sample every 5 s (session required by the hooks).
import type { RequestHandler } from './$types';
import { latestStats, subscribeStats } from '#lib/server/host/monitor.js';
import { sseResponse } from '#lib/server/platform/sse.js';

export const GET: RequestHandler = ({ request }) =>
	sseResponse(
		request,
		({ send }) => {
			const now = latestStats();
			if (now) send('stats', now);
			return subscribeStats((s) => send('stats', s));
		},
		{ latest: ['stats'] }
	);
