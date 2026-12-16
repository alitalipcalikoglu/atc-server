import os from 'node:os';
import { config } from '#lib/server/config.js';
import { agentReady, latestStats, rootDisk } from '#lib/server/monitor.js';
import { backupAttention } from '#lib/server/backup-view.js';
import { openAlertCount } from '#lib/server/notification-view.js';
import { cachedFindings } from '#lib/server/security-view.js';
import { updatesSummary } from '#lib/server/system.js';
import { updateAttention } from '#lib/server/update-view.js';
import { setupStatus } from '#lib/server/setup-status.js';
import { selfUsage } from '#lib/server/self-usage.js';
import type { PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async ({ depends, locals }) => {
	depends(REFRESH.home);
	const agentUp = agentReady();
	const stats = agentUp ? latestStats() : null;
	// the agent reads are independent and mostly cached: in parallel, the slowest one sets the pace
	const [disk, updates, findings, usage, setup] = await Promise.all([
		rootDisk(),
		agentUp ? updatesSummary() : null,
		agentUp ? cachedFindings().catch(() => null) : null,
		agentUp ? selfUsage() : null,
		setupStatus(locals.user!.id, agentUp)
	]);

	return {
		uptimeSeconds: stats ? stats.uptimeSec : Math.floor(os.uptime()),
		load1: stats ? stats.loadavg[0] : (os.loadavg()[0] ?? 0),
		cores: stats ? stats.cpu.cores.length : os.availableParallelism(),
		disk,
		updates,
		backupIssues: backupAttention(),
		openAlerts: openAlertCount(),
		panelUpdate: updateAttention(),
		securityFindings: findings?.length ?? null,
		selfUsage: usage,
		setup,
		install: {
			agentUp,
			agentSocketPath: config.AGENT_SOCKET
		}
	};
};
