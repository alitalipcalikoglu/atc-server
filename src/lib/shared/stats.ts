// Types and pure helpers shared by the server sampler, the SSE client and the charts.
import type { OpResult } from '#lib/shared/agent/ops.js';

export type Stats = OpResult<'system.stats'>;
export type DiskInfo = OpResult<'system.disks'>['disks'][number];
export type SystemInfo = OpResult<'system.info'>;

export const RANGE_VALUES = ['1h', '24h', '7d', '30d', '90d', '365d'] as const;
export type RangeValue = (typeof RANGE_VALUES)[number];
export const RANGE_MS: Record<RangeValue, number> = {
	'1h': 3_600_000,
	'24h': 86_400_000,
	'7d': 7 * 86_400_000,
	'30d': 30 * 86_400_000,
	'90d': 90 * 86_400_000,
	'365d': 365 * 86_400_000
};

/** One chart row; same shape the history endpoint returns. */
export type MetricPoint = {
	at: string;
	cpuPct: number;
	memUsed: number;
	memTotal: number;
	swapUsed: number;
	load1: number;
	netRx: number;
	netTx: number;
	diskRead: number;
	diskWrite: number;
	processes: number;
};

export function statsToPoint(s: Stats): MetricPoint {
	const sum = (k: 'rxBytesPerSec' | 'txBytesPerSec') => s.net.reduce((a, n) => a + n[k], 0);
	return {
		at: s.at,
		cpuPct: s.cpu.usagePct,
		memUsed: s.memory.usedBytes,
		memTotal: s.memory.totalBytes,
		swapUsed: s.memory.swapUsedBytes,
		load1: s.loadavg[0],
		netRx: sum('rxBytesPerSec'),
		netTx: sum('txBytesPerSec'),
		diskRead: s.diskIo.readBytesPerSec,
		diskWrite: s.diskIo.writeBytesPerSec,
		processes: s.processes
	};
}

/** Appends a live sample to a 1 h window: drops older points and ignores samples that are not newer. */
export function appendLive(
	points: readonly MetricPoint[],
	next: MetricPoint,
	windowMs: number
): MetricPoint[] {
	const last = points.at(-1);
	if (last && Date.parse(next.at) <= Date.parse(last.at)) return [...points];
	const from = Date.parse(next.at) - windowMs;
	// the oldest are first: the search ends at the first that stays
	const first = points.findIndex((p) => Date.parse(p.at) >= from);
	return first < 0 ? [next] : [...points.slice(first), next];
}

/**
 * The top of the memory chart: the server's RAM, so the chart shows how full the machine is. A point
 * above it (swap larger than RAM, or samples from before RAM was reduced) widens it; `undefined`
 * (scale to the data) while the total is not known yet.
 */
export function memoryScale(
	total: number,
	points: readonly Pick<MetricPoint, 'memUsed' | 'swapUsed'>[]
): number | undefined {
	if (!(total > 0)) return undefined;
	return points.reduce((top, p) => Math.max(top, p.memUsed, p.swapUsed), total);
}
