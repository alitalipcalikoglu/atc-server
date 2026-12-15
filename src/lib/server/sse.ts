// One Server-Sent Events response helper: cleanup runs exactly once on client abort or cancel.
import type { RequestEvent } from '@sveltejs/kit';

export type SseSender = {
	send: (event: string, data: unknown) => void;
	close: () => void;
};

/**
 * `setup` wires the producer and returns its cleanup. Keepalive comments every 25 s.
 * Never `Readable.toWeb`/`ReadableStream.from`: see the known-pitfalls note on toWebStream.
 */
export function sseResponse(
	request: RequestEvent['request'],
	setup: (sender: SseSender) => () => void
): Response {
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
			// Flush the headers at once: without a first byte the browser's EventSource stays in
			// "connecting" until the first event or keepalive (an idle unit showed "reconnecting" for
			// up to 25 s).
			write(': connected\n\n');
			const keepalive = setInterval(() => write(': keepalive\n\n'), 25_000);
			let teardown = (): void => {};
			const end = (): void => {
				if (closed) return;
				closed = true;
				clearInterval(keepalive);
				teardown();
			};
			cleanup = end;
			const close = (): void => {
				end();
				try {
					controller.close();
				} catch {
					// already closed by the cancel path
				}
			};
			teardown = setup({
				send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
				close
			});
			if (closed) teardown();
			request.signal.addEventListener('abort', close, { once: true });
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
}
