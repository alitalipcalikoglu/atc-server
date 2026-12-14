// Server-sent events: the latest resource sample every 5 s (session required by the hooks).
import type { RequestHandler } from './$types';
import { latestStats, subscribeStats } from '#lib/server/monitor.js';
import type { Stats } from '#lib/shared/stats.js';

export const GET: RequestHandler = ({ request }) => {
	let cleanup = (): void => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const enc = new TextEncoder();
			let closed = false;
			const write = (text: string): void => {
				if (closed) return;
				try {
					controller.enqueue(enc.encode(text));
				} catch {
					closed = true;
				}
			};
			const send = (s: Stats) => write(`event: stats\ndata: ${JSON.stringify(s)}\n\n`);
			const now = latestStats();
			if (now) send(now);
			const unsubscribe = subscribeStats(send);
			const keepalive = setInterval(() => write(': keepalive\n\n'), 25_000);
			cleanup = () => {
				if (closed) return;
				closed = true;
				unsubscribe();
				clearInterval(keepalive);
			};
			request.signal.addEventListener(
				'abort',
				() => {
					cleanup();
					try {
						controller.close();
					} catch {
						// already closed by the cancel path
					}
				},
				{ once: true }
			);
		},
		cancel() {
			cleanup();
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
