import { unreadableSettings } from '#lib/server/settings.js';
import os from 'node:os';
import { config } from '#lib/server/config.js';
import { agentReady, latestStats, rootDisk } from '#lib/server/monitor.js';
import { backupAttention, upcoming } from '#lib/server/backup-view.js';
import { getPlan } from '#lib/server/backups.js';
import { getUserById, twoFactorSummary } from '#lib/server/auth/users.js';
import { brokenChannels, openAlertCount } from '#lib/server/notification-view.js';
import { cachedFindings } from '#lib/server/security-view.js';
import { getService, summarize } from '#lib/server/system.js';
import { systemUpdatesView } from '#lib/server/system-updates-view.js';
import { loadUpdates, updateAttention } from '#lib/server/update-view.js';
import { setupStatus } from '#lib/server/setup-status.js';
import { selfUsage } from '#lib/server/self-usage.js';
import type { PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

const CADDY_UNIT = 'caddy.service';

export const load: PageServerLoad = async ({ depends, locals }) => {
	depends(REFRESH.home);
	const agentUp = agentReady();
	const stats = agentUp ? latestStats() : null;
	// the agent reads are independent and mostly cached: in parallel, the slowest one sets the pace
	const [disk, updates, findings, usage, setup, caddy] = await Promise.all([
		rootDisk(),
		agentUp ? systemUpdatesView() : null,
		agentUp ? cachedFindings().catch(() => null) : null,
		agentUp ? selfUsage() : null,
		setupStatus(locals.user!.id, agentUp),
		// the setup card's Caddy dialog shows it the way its service page does
		agentUp ? getService(CADDY_UNIT).catch(() => null) : null
	]);

	const panelUpdate = updateAttention();
	return {
		uptimeSeconds: stats ? stats.uptimeSec : Math.floor(os.uptime()),
		load1: stats ? stats.loadavg[0] : (os.loadavg()[0] ?? 0),
		cores: stats ? stats.cpu.cores.length : os.availableParallelism(),
		disk,
		updates: updates ? summarize(updates.updates) : null,
		// the updates dialog shows the Services › Updates part with this
		updatesView: updates,
		backupIssues: backupAttention(),
		openAlerts: openAlertCount(),
		brokenChannels: brokenChannels(),
		panelUpdate,
		// the version update dialog shows the Settings › Updates status part with this
		panelUpdates: panelUpdate ? await loadUpdates() : null,
		securityFindings: findings?.length ?? null,
		unreadableSettings: unreadableSettings(),
		selfUsage: usage,
		setup,
		backupPlan: planSummary(),
		caddy: caddy ? { name: CADDY_UNIT, service: caddy } : null,
		security: twoFactorSummary(getUserById(locals.user!.id)!),
		install: {
			agentUp,
			agentSocketPath: config.AGENT_SOCKET
		}
	};
};

/** What the home's backup dialog shows: the switch and the schedule of Backups › Plan. */
function planSummary() {
	const plan = getPlan();
	return {
		enabled: plan.enabled,
		cron: plan.cron,
		checkCron: plan.checkCron,
		nextRuns: upcoming(plan.cron, 2),
		nextCheck: plan.checkCron ? (upcoming(plan.checkCron, 1)[0] ?? null) : null
	};
}
