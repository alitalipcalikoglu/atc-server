// Live resource samples from /api/stats/stream. Reconnects with exponential backoff.
import type { Stats } from '#lib/shared/stats.js';

const BACKOFF_START_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

export type StatsStream = {
	readonly connected: boolean;
	/** Starts the stream; returns the stop function (call it on destroy). */
	start(onStats: (s: Stats) => void): () => void;
};

export function createStatsStream(url = '/api/stats/stream'): StatsStream {
	let connected = $state(false);

	return {
		get connected() {
			return connected;
		},
		start(onStats) {
			let source: EventSource | null = null;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let delay = BACKOFF_START_MS;
			let stopped = false;

			function open(): void {
				source = new EventSource(url);
				source.addEventListener('open', () => {
					connected = true;
					delay = BACKOFF_START_MS;
				});
				source.addEventListener('stats', (e) => {
					try {
						onStats(JSON.parse((e as MessageEvent<string>).data) as Stats);
					} catch {
						// a malformed frame is skipped; the next one replaces it
					}
				});
				source.addEventListener('error', () => {
					connected = false;
					source?.close();
					if (stopped) return;
					timer = setTimeout(open, delay);
					delay = Math.min(delay * 2, BACKOFF_MAX_MS);
				});
			}

			open();
			return () => {
				stopped = true;
				clearTimeout(timer);
				source?.close();
				connected = false;
			};
		}
	};
}
