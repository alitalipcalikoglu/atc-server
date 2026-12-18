import { config } from '#lib/server/config.js';
import { agentReady, latestStats, loadDisks, loadInfo } from '#lib/server/monitor.js';
import { loadSystemSettings } from '#lib/server/system-settings.js';
import { systemUpdatesView } from '#lib/server/system-updates-view.js';
import {
	autoUpdatesAction,
	dnsAction,
	hostnameAction,
	localeAction,
	noteAction,
	publicIpAction,
	ntpAction,
	patchTimeAction,
	powerOffAction,
	rebootAction,
	swapAction,
	quotaEnableAction,
	swappinessAction,
	timezoneAction
} from '#lib/server/system-settings-actions.js';
import { listRemoteDisks } from '#lib/server/remote-disks.js';
import {
	diskReconnectAction,
	diskRemoveAction,
	diskSaveAction
} from '#lib/server/remote-disk-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { quotaStatus } from '#lib/server/disk-quota.js';

const TABS = ['overview', 'disks', 'settings'] as const;
type ServerTab = (typeof TABS)[number];

export const load: PageServerLoad = async ({ url, depends }) => {
	depends(REFRESH.server);
	const requested = url.searchParams.get('tab');
	const tab: ServerTab = TABS.find((t) => t === requested) ?? 'overview';
	const agentUp = agentReady();
	const [disks, remoteDisks, quota] =
		agentUp && tab === 'disks'
			? await Promise.all([loadDisks(), listRemoteDisks(), quotaStatus().catch(() => null)])
			: [null, [], null];
	return {
		tab,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		stats: agentUp ? latestStats() : null,
		info: agentUp && tab === 'overview' ? await loadInfo() : null,
		disks,
		remoteDisks,
		quota,
		settings: agentUp && tab === 'settings' ? await loadSystemSettings() : null,
		updatesView: agentUp && tab === 'settings' ? await systemUpdatesView() : null
	};
};

export const actions: Actions = {
	timezone: timezoneAction,
	ntp: ntpAction,
	locale: localeAction,
	dns: dnsAction,
	patchTime: patchTimeAction,
	swappiness: swappinessAction,
	hostname: hostnameAction,
	note: noteAction,
	publicIp: publicIpAction,
	swap: swapAction,
	autoUpdates: autoUpdatesAction,
	reboot: rebootAction,
	poweroff: powerOffAction,
	diskSave: diskSaveAction,
	diskReconnect: diskReconnectAction,
	diskRemove: diskRemoveAction,
	quotaEnable: quotaEnableAction
};
