// One Server-Sent Events response helper: cleanup runs exactly once on client abort or cancel.
import type { RequestEvent } from '@sveltejs/kit';

export type SseSender = {
	send: (event: string, data: unknown) => void;
	/**
	 * Events that exist already (the lines a job has kept), in their order. They are handed to the
	 * client as it reads, however many they are: nothing of them is copied, so they cost no memory
	 * beyond what holds them anyway. Sent one by one they used to fill the queue at once: a job whose
	 * log had reached its limit closed its stream on every connection, and the browser connected
	 * again every second for as long as the page was open (audit 2026-12-23).
	 */
	replay: (events: readonly (readonly [event: string, data: unknown])[]) => void;
	/** Ends the stream once what waits in it has been read. */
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
	return whileWatched(body, (end) => {
		const timer = setInterval(() => {
			if (!open()) end();
		}, checkMs);
		return () => clearInterval(timer);
	});
}

/**
 * One look for all open streams: every `checkMs` the sessions that have a stream are asked about
 * in one question, and the streams of those that are over end. Each stream had a timer and a
 * question of its own (audit 2026-12-23); how soon a sign-out ends a stream is the same. A
 * question that fails ends nothing: the next round asks again.
 */
export function sessionRounds(
	openOf: (ids: string[]) => ReadonlySet<string>,
	checkMs = SESSION_CHECK_MS
): { watch: (id: string, end: () => void) => () => void; readonly watched: number } {
	const streams = new Map<string, Set<() => void>>();
	let timer: ReturnType<typeof setInterval> | undefined;
	const round = (): void => {
		const ids = [...streams.keys()];
		let open: ReadonlySet<string>;
		try {
			open = openOf(ids);
		} catch {
			return;
		}
		for (const id of ids) if (!open.has(id)) for (const end of [...(streams.get(id) ?? [])]) end();
	};
	return {
		watch(id, end) {
			const ends = streams.get(id) ?? new Set();
			streams.set(id, ends);
			ends.add(end);
			timer ??= setInterval(round, checkMs);
			timer.unref();
			return () => {
				ends.delete(end);
				if (ends.size === 0 && streams.get(id) === ends) streams.delete(id);
				if (streams.size > 0) return;
				clearInterval(timer);
				timer = undefined;
			};
		},
		get watched() {
			return streams.size;
		}
	};
}

/**
 * Passes `body` on until whoever `watch` hands `end` to calls it. `watch` returns its own stop,
 * called once the stream is over either way.
 */
export function whileWatched(
	body: ReadableStream<Uint8Array>,
	watch: (end: () => void) => () => void
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let unwatch: (() => void) | undefined;
	const stop = (): void => {
		unwatch?.();
		unwatch = undefined;
	};
	return new ReadableStream<Uint8Array>(
		{
			start() {
				unwatch = watch(() => {
					stop();
					// the pending read ends with it, and so closes this stream
					void reader.cancel();
				});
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
	/**
	 * Bytes of events that may wait behind a full queue: the first lines of a followed log come in
	 * one burst, before the client has read anything. Twice `maxQueued` unless told otherwise.
	 */
	maxBacklog?: number;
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
				const frame = (event: string, data: unknown): string =>
					`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
				/**
				 * What waits behind a full queue, in order: a replay as it was handed over (references
				 * only) and the events that came meanwhile (as text, counted in `held`).
				 */
				let backlog: (string | readonly [string, unknown] | null)[] = [];
				let head = 0;
				let held = 0;
				const maxBacklog = opts.maxBacklog ?? 2 * (opts.maxQueued ?? SSE_MAX_QUEUED);
				/** `close()` was asked for while events still waited. */
				let closing = false;
				const behind = (): boolean => head < backlog.length;
				const drain = (): void => {
					while (behind() && !full() && !closed) {
						const next = backlog[head]!;
						backlog[head++] = null;
						if (typeof next === 'string') {
							held -= next.length;
							write(next);
						} else write(frame(next[0], next[1]));
					}
					if (behind()) return;
					backlog = [];
					head = 0;
					held = 0;
					if (closing) hangUp();
				};
				flush = () => {
					drain();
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
					if (fullAtKeepalive) return hangUp();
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
				/** Ends the stream now, whatever still waits. */
				function hangUp(): void {
					end();
					backlog = [];
					try {
						controller.close();
					} catch {
						// already closed by the cancel path
					}
				}
				const close = (): void => {
					if (behind() && !closed) closing = true;
					else hangUp();
				};
				const sender: SseSender = {
					send: (event, data) => {
						if (closed) return;
						const text = frame(event, data);
						if (!behind() && !full()) return write(text);
						if (latest.has(event)) return void waiting.set(event, text);
						// behind what waits already, in its order
						if (held + text.length <= maxBacklog) {
							backlog.push(text);
							held += text.length;
							return;
						}
						// a client this far behind reconnects and gets the endpoint's replay instead
						hangUp();
					},
					replay: (events) => {
						if (closed) return;
						for (const e of events) backlog.push(e);
						drain();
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
				if (request.signal.aborted) hangUp();
				else request.signal.addEventListener('abort', hangUp, { once: true });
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
