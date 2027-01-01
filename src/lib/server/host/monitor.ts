// One entry point for monitoring data used by the pages and endpoints: the real sampler and agent,
// or made-up measurements in the browser tests, where nothing samples the server.
import { diskPercent } from '#lib/shared/disk-percent.js';
import { fake } from '#lib/server/fake.js';
import { statfs } from 'node:fs/promises';
import { agent } from '#lib/server/agent/client.js';
import { history, isAgentUp, latest, subscribe } from '#lib/server/host/metrics.js';
// (small, and asked for figures that are given at once)
// dup-check: allow fake-import
import {
	FAKE_INTERVAL_MS,
	fakeDisks,
	fakeHistory,
	fakeNow
} from '#lib/server/host/metrics-fake.js';
import type { DiskInfo, MetricPoint, RangeValue, Stats, SystemInfo } from '#lib/shared/stats.js';

export const agentReady = (): boolean => fake() || isAgentUp();
export const latestStats = (): Stats | null => (fake() ? fakeNow() : latest());

export function subscribeStats(fn: (s: Stats) => void, opts: { page?: boolean } = {}): () => void {
	if (!fake()) return subscribe(fn, opts);
	const timer = setInterval(() => fn(fakeNow()), FAKE_INTERVAL_MS);
	return () => clearInterval(timer);
}

export const historyPoints = (range: RangeValue): MetricPoint[] =>
	fake() ? fakeHistory(range) : history(range);

/** Null when the agent is down or the call fails. */
export type RootDisk = { total: number; used: number; free: number; usedPercent: number };
/** The root filesystem of this host (the panel runs on it): one statfs, no agent round trip. */
export async function rootDisk(): Promise<RootDisk> {
	if (fake()) {
		const root = fakeDisks.find((d) => d.mount === '/');
		if (root && root.totalBytes > 0)
			return {
				total: root.totalBytes,
				used: root.usedBytes,
				free: root.availableBytes,
				usedPercent: Math.round(diskPercent(root))
			};
	}
	const fsStat = await statfs('/');
	const total = fsStat.blocks * fsStat.bsize;
	const free = fsStat.bavail * fsStat.bsize;
	const used = (fsStat.blocks - fsStat.bfree) * fsStat.bsize;
	const usedPercent = Math.round(diskPercent({ usedBytes: used, availableBytes: free }));
	return { total, used, free, usedPercent };
}

export async function loadDisks(): Promise<DiskInfo[] | null> {
	if (!agentReady()) return null;
	try {
		return (await agent.call('system.disks', {})).disks;
	} catch {
		return null;
	}
}

export async function loadInfo(): Promise<SystemInfo | null> {
	if (!agentReady()) return null;
	try {
		return await agent.call('system.info', {});
	} catch {
		return null;
	}
}
