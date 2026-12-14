// One entry point for monitoring data used by the pages and endpoints: the real sampler and agent,
// or (only when ATC_E2E_FAKE_STATS=1, set by the Playwright web server) deterministic fakes.
import { agent } from '#lib/server/agent/client.js';
import { history, isAgentUp, latest, subscribe } from '#lib/server/metrics.js';
import {
	FAKE_INTERVAL_MS,
	fakeDisks,
	fakeHistory,
	fakeInfo,
	fakeNow
} from '#lib/server/metrics-fake.js';
import type { DiskInfo, MetricPoint, RangeValue, Stats, SystemInfo } from '#lib/shared/stats.js';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

export const agentReady = (): boolean => fake() || isAgentUp();
export const latestStats = (): Stats | null => (fake() ? fakeNow() : latest());

export function subscribeStats(fn: (s: Stats) => void): () => void {
	if (!fake()) return subscribe(fn);
	const timer = setInterval(() => fn(fakeNow()), FAKE_INTERVAL_MS);
	return () => clearInterval(timer);
}

export const historyPoints = (range: RangeValue): MetricPoint[] =>
	fake() ? fakeHistory(range) : history(range);

/** Null when the agent is down or the call fails. */
export async function loadDisks(): Promise<DiskInfo[] | null> {
	if (fake()) return fakeDisks;
	if (!isAgentUp()) return null;
	try {
		return (await agent.call('system.disks', {})).disks;
	} catch {
		return null;
	}
}

export async function loadInfo(): Promise<SystemInfo | null> {
	if (fake()) return fakeInfo;
	if (!isAgentUp()) return null;
	try {
		return await agent.call('system.info', {});
	} catch {
		return null;
	}
}
