import { forReader } from '#lib/server/auth/reader.js';
import { mayChange } from '#lib/server/auth/access.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { unreadableSettings } from '#lib/server/settings.js';
import os from 'node:os';
import { config } from '#lib/server/config.js';
import { agentReady, latestStats, rootDisk } from '#lib/server/host/monitor.js';
import { backupAttention, upcoming } from '#lib/server/backup/backup-view.js';
import { getPlan } from '#lib/server/backup/backup-selection.js';
import { getUserById, twoFactorSummary } from '#lib/server/auth/users.js';
import { brokenChannels, openAlertCount } from '#lib/server/notify/notification-view.js';
import { cachedFindings } from '#lib/server/security/security-view.js';
import { summarize } from '#lib/server/host/system.js';
import { systemUpdatesView } from '#lib/server/host/system-updates-view.js';
import { updateAttention } from '#lib/server/panel/update-view.js';
import { setupStatus } from '#lib/server/panel/setup-status.js';
import { hosted } from '#lib/server/panel/hosted.js';
import { selfUsage } from '#lib/server/panel/self-usage.js';
import type { PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async (event) => {
	const { depends, locals } = event;
	// what is still open on the server, and the ways to close it, are the administrators'
	const full = mayChange(event);
	depends(REFRESH.home);
	const agentUp = agentReady();
	const stats = agentUp ? latestStats() : null;
	// the agent reads are independent and mostly cached: in parallel, the slowest one sets the pace
	// (what only a window shows is not read here: the window asks, see server/home-parts.ts)
	const [disk, updates, findings, usage, setup, mine] = await Promise.all([
		rootDisk(),
		agentUp ? systemUpdatesView() : null,
		agentUp && full ? cachedFindings().catch(() => null) : null,
		agentUp ? selfUsage() : null,
		full ? setupStatus(signedIn({ locals }).id, agentUp) : null,
		hosted(agentUp)
	]);

	const panelUpdate = full ? updateAttention() : null;
	return forReader(event, {
		uptimeSeconds: stats ? stats.uptimeSec : Math.floor(os.uptime()),
		load1: stats ? stats.loadavg[0] : (os.loadavg()[0] ?? 0),
		cores: stats ? stats.cpu.cores.length : os.availableParallelism(),
		disk,
		updates: updates ? summarize(updates.updates) : null,
		backupIssues: backupAttention(),
		openAlerts: openAlertCount(),
		brokenChannels: brokenChannels(),
		panelUpdate,
		securityFindings: findings?.length ?? null,
		unreadableSettings: full ? unreadableSettings() : [],
		selfUsage: usage,
		hosted: mine,
		setup,
		backupPlan: planSummary(),
		// whether the setup card can open Caddy's window: the agent is there to ask
		caddy: agentUp && full,
		security: twoFactorSummary(getUserById(signedIn({ locals }).id)!),
		install: {
			agentUp,
			agentSocketPath: config.AGENT_SOCKET
		}
	});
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
