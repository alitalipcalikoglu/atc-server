import { forReader } from '#lib/server/auth/reader.js';
import { pageReads } from '#lib/server/platform/reads.js';
import { config } from '#lib/server/config.js';
import { agentReady, latestStats, loadDisks, loadInfo } from '#lib/server/host/monitor.js';
import { loadSystemSettings } from '#lib/server/host/system-settings.js';
import { systemUpdatesView } from '#lib/server/host/system-updates-view.js';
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
	memoryGuardAction,
	swappinessAction,
	timezoneAction
} from '#lib/server/host/system-settings-actions.js';
import { listRemoteDisks } from '#lib/server/host/remote-disks.js';
import {
	diskReconnectAction,
	diskRemoveAction,
	diskSaveAction
} from '#lib/server/host/remote-disk-actions.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { loadTasks, taskActions } from '#lib/server/host/task-actions.js';
import type { Actions, PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { quotaStatus } from '#lib/server/host/disk-quota.js';
import { vpnActions } from '#lib/server/vpn/actions.js';
import { loadSelf } from '#lib/server/panel/self.js';
import { loadJournal, loadServices, serviceActions } from '#lib/server/host/services-view.js';
import { loadVpn } from '#lib/server/vpn/view.js';

const TABS = ['overview', 'disks', 'tasks', 'vpn', 'services', 'journal', 'settings'] as const;
type ServerTab = (typeof TABS)[number];

export const load: PageServerLoad = async (event) => {
	const { url, depends } = event;
	depends(REFRESH.server);
	const requested = url.searchParams.get('tab');
	const tab: ServerTab = TABS.find((t) => t === requested) ?? 'overview';
	// the commands may hold secrets and run with any user's rights
	if (tab === 'tasks' || tab === 'vpn') requireSudo(event);
	if (tab === 'services' || tab === 'journal') depends(REFRESH.services);
	const agentUp = agentReady();
	const reads = pageReads('server');
	const [disks, remoteDisks, quota] =
		agentUp && tab === 'disks'
			? await Promise.all([loadDisks(), listRemoteDisks(), quotaStatus().catch(() => null)])
			: [null, [], null];
	const [settings, updatesView] =
		agentUp && tab === 'settings'
			? await Promise.all([loadSystemSettings(reads), systemUpdatesView()])
			: [null, null];
	return forReader(event, {
		tab,
		agentUp,
		socketPath: config.AGENT_SOCKET,
		stats: agentUp ? latestStats() : null,
		info: agentUp && tab === 'overview' ? await loadInfo() : null,
		self: tab === 'overview' ? await loadSelf() : null,
		// the charts offer the ranges that much holds
		metricsDays: getMaintenance().metricsDays,
		disks,
		remoteDisks,
		quota,
		tasks: tab === 'tasks' ? await loadTasks(reads) : null,
		settings,
		updatesView,
		services: tab === 'services' ? await loadServices(url) : null,
		journal: tab === 'journal' ? await loadJournal(url) : null,
		vpn: tab === 'vpn' ? await loadVpn(event.getClientAddress()) : null,
		// last: what the reads above could not get
		unread: reads.error
	});
};

export const actions: Actions = {
	timezone: timezoneAction,
	ntp: ntpAction,
	locale: localeAction,
	dns: dnsAction,
	patchTime: patchTimeAction,
	swappiness: swappinessAction,
	memoryGuard: memoryGuardAction,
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
	quotaEnable: quotaEnableAction,
	...serviceActions,
	...taskActions,
	...vpnActions
};
