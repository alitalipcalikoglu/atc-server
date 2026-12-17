// One Server-Sent Events response helper: cleanup runs exactly once on client abort or cancel.
import type { RequestEvent } from '@sveltejs/kit';

export type SseSender = {
	send: (event: string, data: unknown) => void;
	close: () => void;
};

/** How soon an open stream or terminal notices that its session is over. */
export const SESSION_CHECK_MS = 3000;

/** Passes an event stream on until `open()` says no: signing out also ends what is already open. */
export function whileOpen(
	body: ReadableStream<Uint8Array>,
	open: () => boolean,
	checkMs = SESSION_CHECK_MS
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let timer: ReturnType<typeof setInterval>;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			timer = setInterval(() => {
				if (open()) return;
				clearInterval(timer);
				// the pending read ends with it, and so closes this stream
				void reader.cancel();
			}, checkMs);
			const pump = async (): Promise<void> => {
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						controller.enqueue(value);
					}
					controller.close();
				} catch {
					// cancelled by the browser, or the source failed: there is nobody to tell
				} finally {
					clearInterval(timer);
				}
			};
			void pump();
		},
		cancel(reason) {
			clearInterval(timer);
			return reader.cancel(reason);
		}
	});
}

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
