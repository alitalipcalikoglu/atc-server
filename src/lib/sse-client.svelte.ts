// Browser side of the SSE endpoints: EventSource with exponential-backoff reconnect. A stream
// closes while its tab stays in the background and opens again (with the endpoint's replay) when
// the tab is shown: a forgotten tab costs the server nothing.
import { whenVisible } from '#lib/visible.js';

const BACKOFF_START_MS = 1000;
/** A quick look at another tab keeps the stream open. */
export const HIDDEN_GRACE_MS = 30_000;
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
			const pause = (): void => {
				clearTimeout(timer);
				source?.close();
				source = null;
				connected = false;
			};
			const stopVisible = whenVisible(
				pause,
				() => {
					if (stopped) return;
					delay = BACKOFF_START_MS;
					open();
				},
				HIDDEN_GRACE_MS
			);
			const stop = (): void => {
				stopped = true;
				stopVisible();
				pause();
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
					if (stopped || source !== es) return;
					timer = setTimeout(open, delay);
					delay = Math.min(delay * 2, BACKOFF_MAX_MS);
				});
			}
			open();
			return stop;
		}
	};
}
