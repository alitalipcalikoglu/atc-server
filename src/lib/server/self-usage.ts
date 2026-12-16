// The panel's own footprint on the server (home page card): CPU and memory of the panel, agent and
// Caddy units from their cgroups, and the disk the installation, its data and logs take. The disk
// part walks /opt/atc-server, so the answer is cached; the unit part is cheap and refreshed with it.
import { agent } from '#lib/server/agent/client.js';
import { agentReady } from '#lib/server/monitor.js';
import { config } from '#lib/server/config.js';
import { Cached } from '#lib/server/cache.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export const SELF_UNITS = ['atc-panel.service', 'atc-agent.service', 'caddy.service'] as const;
export type SelfUnit = (typeof SELF_UNITS)[number];
export const INSTALL_DIR = '/opt/atc-server';
export const LOG_DIR = '/var/log/atc-server';

export type SelfUsage = {
	at: string;
	units: Record<SelfUnit, { running: boolean; memoryBytes: number; cpuPct: number }>;
	disk: { install: number; data: number; logs: number };
};

const TTL_MS = 5 * 60_000;
const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
/** The disk part (a `du` over the installation) is reused for five minutes; units are live. */
const diskCache = new Cached('self-usage.disk', ['home'], TTL_MS, async () => {
	const r = await agent.call(
		'system.selfUsage',
		{ units: [], paths: [INSTALL_DIR, config.DATA_DIR, LOG_DIR] },
		{ timeoutMs: 300_000 }
	);
	const bytes = (path: string) => r.paths.find((p) => p.path === path)?.bytes ?? 0;
	return { install: bytes(INSTALL_DIR), data: bytes(config.DATA_DIR), logs: bytes(LOG_DIR) };
});

function shape(r: OpResult<'system.selfUsage'>, at: Date): Omit<SelfUsage, 'disk'> {
	const unit = (name: SelfUnit) => {
		const u = r.units.find((x) => x.unit === name);
		return u
			? { running: u.running, memoryBytes: u.memoryBytes, cpuPct: u.cpuPct }
			: { running: false, memoryBytes: 0, cpuPct: 0 };
	};
	return {
		at: at.toISOString(),
		units: {
			'atc-panel.service': unit('atc-panel.service'),
			'atc-agent.service': unit('atc-agent.service'),
			'caddy.service': unit('caddy.service')
		}
	};
}

/** Null when the agent is down (the card is then left out). */
export async function selfUsage(now = new Date()): Promise<SelfUsage | null> {
	if (fake())
		return {
			at: now.toISOString(),
			units: {
				'atc-panel.service': { running: true, memoryBytes: 62 * 1024 * 1024, cpuPct: 0.4 },
				'atc-agent.service': { running: true, memoryBytes: 58 * 1024 * 1024, cpuPct: 0.1 },
				'caddy.service': { running: true, memoryBytes: 24 * 1024 * 1024, cpuPct: 0 }
			},
			disk: { install: 1_622_052_744, data: 5_816_897, logs: 82_881 }
		};
	if (!agentReady()) return null;
	try {
		// units are live (cheap cgroup reads); the disk walk comes from the cache
		const [units, disk] = await Promise.all([
			agent.call('system.selfUsage', { units: [...SELF_UNITS], paths: [] }, { timeoutMs: 15_000 }),
			diskCache.get()
		]);
		return { ...shape(units, now), disk };
	} catch {
		return null;
	}
}

export function resetSelfUsageCache(): void {
	diskCache.invalidate();
}
