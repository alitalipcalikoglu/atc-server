// Browser side of the SSE endpoints: EventSource with exponential-backoff reconnect. A stream
// closes while its tab stays in the background and opens again (with the endpoint's replay) when
// the tab is shown: a forgotten tab costs the server nothing.
import { whenVisible } from '#lib/visible.js';

const BACKOFF_START_MS = 1000;
/** A quick look at another tab keeps the stream open. */
export const HIDDEN_GRACE_MS = 30_000;
const BACKOFF_MAX_MS = 30_000;
/**
 * A stream that stayed open this long was a working one: the next reconnect starts from the short
 * wait again. One that closes sooner keeps doubling it. The wait used to start over at every open:
 * a stream the server ended right after opening it was opened again every second for as long as
 * the page was there (audit 2026-12-23).
 */
export const STABLE_MS = 10_000;

/** The wait before the next reconnect, given the last one and how long the stream was open. */
export function nextDelay(delay: number, openMs: number | null): { wait: number; next: number } {
	const wait = openMs !== null && openMs >= STABLE_MS ? BACKOFF_START_MS : delay;
	return { wait, next: Math.min(wait * 2, BACKOFF_MAX_MS) };
}

/**
 * Attempts in a row that never opened, after which the stream is "stuck": the server is there and
 * refuses (a session that ended answers 401, which EventSource reports as a plain error). The page
 * was left as it was, asking again every 30 seconds for as long as it stayed open (audit
 * 2026-12-23). Told once per run of failures; a stream that opens starts the count over.
 */
export const STUCK_AFTER = 3;
export const isStuck = (neverOpened: number): boolean => neverOpened === STUCK_AFTER;

export type SseHandlers = {
	/** Named events; `close` stops the stream for good (no reconnect). */
	events: Record<string, (data: string, close: () => void) => void>;
	/** Called on every (re)connect, e.g. to drop lines the server is about to replay. */
	onopen?: () => void;
	/** The stream did not open `STUCK_AFTER` times in a row (see `isStuck`). */
	onstuck?: () => void;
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
			let neverOpened = 0;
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
				let openedAt: number | null = null;
				es.addEventListener('open', () => {
					connected = true;
					openedAt = Date.now();
					neverOpened = 0;
					handlers.onopen?.();
				});
				for (const [name, fn] of Object.entries(handlers.events)) {
					es.addEventListener(name, (e) => fn((e as MessageEvent<string>).data, stop));
				}
				es.addEventListener('error', () => {
					connected = false;
					es.close();
					if (stopped || source !== es) return;
					if (openedAt === null && isStuck(++neverOpened)) handlers.onstuck?.();
					const { wait, next } = nextDelay(delay, openedAt === null ? null : Date.now() - openedAt);
					timer = setTimeout(open, wait);
					delay = next;
				});
			}
			open();
			return stop;
		}
	};
}
