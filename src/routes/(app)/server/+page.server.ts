import { config } from '#lib/server/config.js';
import { agentReady, latestStats, loadDisks, loadInfo } from '#lib/server/monitor.js';
import { loadSystemSettings } from '#lib/server/system-settings.js';
import {
	autoUpdatesAction,
	hostnameAction,
	noteAction,
	publicIpAction,
	ntpAction,
	powerOffAction,
	rebootAction,
	swapAction,
	timezoneAction
} from '#lib/server/system-settings-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const TABS = ['overview', 'disks', 'settings'] as const;
type ServerTab = (typeof TABS)[number];

export const load: PageServerLoad = async ({ url, depends }) => {
	depends(REFRESH.server);
	const requested = url.searchParams.get('tab');
	const tab: ServerTab = TABS.find((t) => t === requested) ?? 'overview';
	const agentUp = agentReady();
	return {
		tab,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		stats: agentUp ? latestStats() : null,
		info: agentUp && tab === 'overview' ? await loadInfo() : null,
		disks: agentUp && tab === 'disks' ? await loadDisks() : null,
		settings: agentUp && tab === 'settings' ? await loadSystemSettings() : null
	};
};

export const actions: Actions = {
	timezone: timezoneAction,
	ntp: ntpAction,
	hostname: hostnameAction,
	note: noteAction,
	publicIp: publicIpAction,
	swap: swapAction,
	autoUpdates: autoUpdatesAction,
	reboot: rebootAction,
	poweroff: powerOffAction
};
