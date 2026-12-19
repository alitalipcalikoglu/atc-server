// What the panel and the agent cost themselves: memory and how long the event loop was held (the
// delay every request or op waited on top of its own work), as the Server page shows them. One
// histogram per process, read and reset once a minute: the figures are the last full minute.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { SelfUsage } from '../agent/ops.ts';

export type { SelfUsage };

let histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
let lastMinute: { p99: number; max: number } | null = null;
const started = Date.now();

/** Starts measuring the event loop of this process; a second call does nothing. */
export function watchLoopDelay(): void {
	if (histogram) return;
	const h = monitorEventLoopDelay({ resolution: 20 });
	h.enable();
	histogram = h;
	setInterval(() => {
		lastMinute = { p99: h.percentile(99) / 1e6, max: h.max / 1e6 };
		h.reset();
	}, 60_000).unref();
}

const ms = (n: number) => Math.round(n * 10) / 10;

export function selfUsage(): SelfUsage {
	const mem = process.memoryUsage();
	return {
		rssBytes: mem.rss,
		heapUsedBytes: mem.heapUsed,
		uptimeSec: Math.floor((Date.now() - started) / 1000),
		loopDelayP99Ms: lastMinute ? ms(lastMinute.p99) : null,
		loopDelayMaxMs: lastMinute ? ms(lastMinute.max) : null
	};
}
