// Live resource samples from /api/stats/stream. Reconnects with exponential backoff.
import { createSseClient } from '#lib/sse-client.svelte.js';
import type { Stats } from '#lib/shared/stats.js';

export type StatsStream = {
	readonly connected: boolean;
	/** Starts the stream; returns the stop function (call it on destroy). */
	start(onStats: (s: Stats) => void): () => void;
};

export function createStatsStream(url = '/api/stats/stream'): StatsStream {
	const sse = createSseClient();
	return {
		get connected() {
			return sse.connected;
		},
		start(onStats) {
			return sse.start(() => url, {
				events: {
					stats: (data) => {
						try {
							onStats(JSON.parse(data) as Stats);
						} catch {
							// a malformed frame is skipped; the next one replaces it
						}
					}
				}
			});
		}
	};
}
