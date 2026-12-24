// What the panel and the agent cost themselves: memory and how long the event loop was held (the
// delay every request or op waited on top of its own work), as the Server page shows them. One
// histogram per process, read and reset once a minute: the figures are the last full minute.
import { readdirSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { SelfUsage } from '../agent/ops.ts';
import { MinuteWindow, rollMinuteWindows } from './minute-window.ts';
import { guardCounts } from '../../../../server/process-guard.mjs';

export type { SelfUsage };

/**
 * The histogram's timer period; each recorded value is the whole period plus the delay. A tenth of
 * a second: the figures the page shows are the worst of a minute (p99 and the longest), and a hold
 * shorter than this is not one anybody acts on. At 20 ms each of the two processes woke fifty
 * times a second for it, for as long as it ran (audit 2026-12-23).
 */
export const RESOLUTION_MS = 100;
/** The delay alone, in milliseconds, from a recorded value in nanoseconds. */
export const overResolution = (ns: number): number => Math.max(0, ns / 1e6 - RESOLUTION_MS);

let histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
let lastMinute: { p99: number; max: number; cpuPct: number } | null = null;
/** How long ops waited for a slot (the agent's heavy reads); unused in the panel. */
export const opWait = new MinuteWindow();
const started = Date.now();

/** Starts measuring the event loop of this process; a second call does nothing. */
export function watchLoopDelay(): void {
	if (histogram) return;
	const h = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
	h.enable();
	histogram = h;
	let cpuFrom = process.cpuUsage();
	let wallFrom = performance.now();
	setInterval(() => {
		const cpu = process.cpuUsage(cpuFrom);
		const wall = performance.now() - wallFrom;
		cpuFrom = process.cpuUsage();
		wallFrom = performance.now();
		lastMinute = {
			p99: overResolution(h.percentile(99)),
			max: overResolution(h.max),
			cpuPct: cpuShare(cpu.user + cpu.system, wall)
		};
		h.reset();
		rollMinuteWindows();
	}, 60_000).unref();
}

const ms = (n: number) => Math.round(n * 10) / 10;

/** CPU time (µs) over wall time (ms) as a percent of one core, one decimal. */
export const cpuShare = (cpuMicros: number, wallMs: number): number =>
	wallMs > 0 ? Math.round((cpuMicros / 1000 / wallMs) * 1000) / 10 : 0;

/** Open file descriptors of this process; null where /proc is not there. */
function openFds(): number | null {
	try {
		return readdirSync('/proc/self/fd').length;
	} catch {
		return null;
	}
}

export function selfUsage(): SelfUsage {
	const mem = process.memoryUsage();
	return {
		rssBytes: mem.rss,
		heapUsedBytes: mem.heapUsed,
		uptimeSec: Math.floor((Date.now() - started) / 1000),
		loopDelayP99Ms: lastMinute ? ms(lastMinute.p99) : null,
		loopDelayMaxMs: lastMinute ? ms(lastMinute.max) : null,
		cpuPct: lastMinute ? lastMinute.cpuPct : null,
		fds: openFds(),
		opWaitP95Ms: opWait.lastMinute.p95,
		opWaits: opWait.lastMinute.n,
		unhandled: guardCounts().rejections
	};
}
