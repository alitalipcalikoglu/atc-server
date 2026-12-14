import { config } from '#lib/server/config.js';
import { agentReady, latestStats, loadDisks, loadInfo } from '#lib/server/monitor.js';
import type { PageServerLoad } from './$types';

const TABS = ['overview', 'disks'] as const;
type ServerTab = (typeof TABS)[number];

export const load: PageServerLoad = async ({ url }) => {
	const requested = url.searchParams.get('tab');
	const tab: ServerTab = TABS.find((t) => t === requested) ?? 'overview';
	const agentUp = agentReady();
	return {
		tab,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		stats: agentUp ? latestStats() : null,
		info: agentUp && tab === 'overview' ? await loadInfo() : null,
		disks: agentUp && tab === 'disks' ? await loadDisks() : null
	};
};
