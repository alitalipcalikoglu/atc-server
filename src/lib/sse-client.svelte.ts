// Browser side of the SSE endpoints: EventSource with exponential-backoff reconnect.
const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

export type SseHandlers = {
	/** Named events; `close` stops the stream for good (no reconnect). */
	events: Record<string, (data: string, close: () => void) => void>;
	/** Called on every (re)connect, e.g. to drop lines the server is about to replay. */
	onopen?: () => void;
};

export type SseClient = {
	readonly connected: boolean;
	/** `url` is evaluated on every (re)connect. Returns the stop function. */
	start(url: () => string, handlers: SseHandlers): () => void;
};

export function createSseClient(): SseClient {
	let connected = $state(false);
	return {
		get connected() {
			return connected;
		},
		start(url, handlers) {
			let source: EventSource | null = null;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let delay = BACKOFF_START_MS;
			let stopped = false;
			const stop = (): void => {
				stopped = true;
				clearTimeout(timer);
				source?.close();
				connected = false;
			};
			function open(): void {
				const es = new EventSource(url());
				source = es;
				es.addEventListener('open', () => {
					connected = true;
					delay = BACKOFF_START_MS;
					handlers.onopen?.();
				});
				for (const [name, fn] of Object.entries(handlers.events)) {
					es.addEventListener(name, (e) => fn((e as MessageEvent<string>).data, stop));
				}
				es.addEventListener('error', () => {
					connected = false;
					es.close();
					if (stopped) return;
					timer = setTimeout(open, delay);
					delay = Math.min(delay * 2, BACKOFF_MAX_MS);
				});
			}
			open();
			return stop;
		}
	};
}
