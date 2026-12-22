// One Server-Sent Events response helper: cleanup runs exactly once on client abort or cancel.
import type { RequestEvent } from '@sveltejs/kit';

export type SseSender = {
	send: (event: string, data: unknown) => void;
	close: () => void;
};

/** How soon an open stream or terminal notices that its session is over. */
export const SESSION_CHECK_MS = 3000;

/**
 * Passes an event stream on until `open()` says no: signing out also ends what is already open.
 * It reads from the source only when its own reader asks (no buffer of its own), so a slow client
 * fills the source's queue and the source's limit (`sseResponse`) applies.
 */
export function whileOpen(
	body: ReadableStream<Uint8Array>,
	open: () => boolean,
	checkMs = SESSION_CHECK_MS
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let timer: ReturnType<typeof setInterval> | undefined;
	const stop = (): void => clearInterval(timer);
	return new ReadableStream<Uint8Array>(
		{
			start() {
				timer = setInterval(() => {
					if (open()) return;
					stop();
					// the pending read ends with it, and so closes this stream
					void reader.cancel();
				}, checkMs);
			},
			async pull(controller) {
				try {
					const { done, value } = await reader.read();
					if (done) {
						stop();
						controller.close();
					} else controller.enqueue(value);
				} catch {
					// cancelled by the browser, or the source failed: there is nobody to tell
					stop();
					try {
						controller.close();
					} catch {
						// already closed
					}
				}
			},
			cancel(reason) {
				stop();
				return reader.cancel(reason);
			}
		},
		// nothing read ahead: one chunk at a time, when the consumer wants it
		{ highWaterMark: 0 }
	);
}

/** Bytes a stream may hold for a client that reads slowly; past it the stream acts (see below). */
export const SSE_MAX_QUEUED = 256 * 1024;

export type SseOptions = {
	/**
	 * Events of which only the newest matters (a metric sample): while the client lags, the newest
	 * waits and replaces the older one instead of piling up. Other events never wait in memory: past
	 * the limit the stream ends, and the client's reconnect gets the lines replayed by the endpoint.
	 */
	latest?: readonly string[];
	maxQueued?: number;
	/** Test hook: the keepalive interval. */
	keepaliveMs?: number;
};

/** A comment line now and then keeps proxies from closing an idle stream. */
export const SSE_KEEPALIVE_MS = 25_000;

/**
 * Streams open at once, all pages together. Review: nothing limited them, and each followed log is a
 * program on the server; far more than one person's tabs and windows need.
 */
export const SSE_MAX_OPEN = 200;
let openStreams = 0;

/**
 * `setup` wires the producer and returns its cleanup. Keepalive comments every 25 s, within the
 * same queue limit as the events.
 * Never `Readable.toWeb`/`ReadableStream.from`: see the known-pitfalls note on toWebStream.
 */
export function sseResponse(
	request: RequestEvent['request'],
	setup: (sender: SseSender) => () => void,
	opts: SseOptions = {}
): Response {
	if (openStreams >= SSE_MAX_OPEN)
		return new Response(null, { status: 503, headers: { 'retry-after': '30' } });
	openStreams++;
	let cleanup = (): void => {};
	let flush = (): void => {};
	const latest = new Set(opts.latest ?? []);
	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				const enc = new TextEncoder();
				let closed = false;
				const write = (text: string): void => {
					if (closed) return;
					try {
						controller.enqueue(enc.encode(text));
					} catch {
						// the client is gone: the source and the timer end with it
						cleanup();
					}
				};
				/** The newest event of each `latest` kind that waits for the client to catch up. */
				const waiting = new Map<string, string>();
				const full = (): boolean => (controller.desiredSize ?? 1) <= 0;
				flush = () => {
					for (const [event, text] of waiting) {
						if (full()) return;
						waiting.delete(event);
						write(text);
					}
				};
				// Flush the headers at once: without a first byte the browser's EventSource stays in
				// "connecting" until the first event or keepalive (an idle unit showed "reconnecting" for
				// up to 25 s).
				write(': connected\n\n');
				// A keepalive goes through the same limit as the events: while the client's queue is
				// full the data waiting there already keeps the connection alive, so none is added; full
				// at two keepalives in a row (a client that read nothing for a whole interval), the
				// stream ends and the client's reconnect gets the endpoint's replay.
				let fullAtKeepalive = false;
				const keepalive = setInterval(() => {
					if (!full()) {
						fullAtKeepalive = false;
						return write(': keepalive\n\n');
					}
					if (fullAtKeepalive) return close();
					fullAtKeepalive = true;
				}, opts.keepaliveMs ?? SSE_KEEPALIVE_MS);
				let teardown = (): void => {};
				const end = (): void => {
					if (closed) return;
					closed = true;
					openStreams--;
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
				const sender: SseSender = {
					send: (event, data) => {
						const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
						if (!full()) return write(text);
						if (latest.has(event)) return void waiting.set(event, text);
						// a client this far behind reconnects and gets the endpoint's replay instead
						close();
					},
					close
				};
				try {
					teardown = setup(sender);
				} catch (e) {
					end();
					throw e;
				}
				if (closed) teardown();
				if (request.signal.aborted) close();
				else request.signal.addEventListener('abort', close, { once: true });
			},
			pull() {
				flush();
			},
			cancel() {
				cleanup();
			}
		},
		{ highWaterMark: opts.maxQueued ?? SSE_MAX_QUEUED, size: (chunk) => chunk.byteLength }
	);
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
}
