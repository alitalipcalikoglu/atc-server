// Server-sent events: the latest resource sample every 5 s (session required by the hooks).
import type { RequestHandler } from './$types';
import { latest, subscribe, type Stats } from '#lib/server/metrics.js';

export const GET: RequestHandler = ({ request }) => {
	let unsubscribe: (() => void) | undefined;
	let keepalive: NodeJS.Timeout | undefined;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const enc = new TextEncoder();
			const send = (s: Stats) =>
				controller.enqueue(enc.encode(`event: stats\ndata: ${JSON.stringify(s)}\n\n`));
			const now = latest();
			if (now) send(now);
			unsubscribe = subscribe(send);
			keepalive = setInterval(() => controller.enqueue(enc.encode(': keepalive\n\n')), 25_000);
			request.signal.addEventListener('abort', () => controller.close(), { once: true });
		},
		cancel() {
			unsubscribe?.();
			if (keepalive) clearInterval(keepalive);
		}
	});
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
};
