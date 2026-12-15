import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { config } from '#lib/server/config.js';
import { isMigrated } from '#lib/server/db/index.js';
import { agentReady, latestStats, loadDisks } from '#lib/server/monitor.js';
import { backupAttention } from '#lib/server/backup-view.js';
import { openAlertCount } from '#lib/server/notification-view.js';
import { findingsNow } from '#lib/server/security-view.js';
import { updatesSummary } from '#lib/server/system.js';
import { updateAttention } from '#lib/server/update-view.js';
import { selfUsage } from '#lib/server/self-usage.js';
import type { PageServerLoad } from './$types';
import { REFRESH } from '#lib/refresh.js';

export const load: PageServerLoad = async ({ depends }) => {
	depends(REFRESH.home);
	const agentUp = agentReady();
	const stats = agentUp ? latestStats() : null;
	const root = agentUp ? ((await loadDisks())?.find((d) => d.mount === '/') ?? null) : null;

	let disk: { total: number; free: number; usedPercent: number };
	if (root && root.totalBytes > 0) {
		disk = {
			total: root.totalBytes,
			free: root.availableBytes,
			usedPercent: Math.round((root.usedBytes / root.totalBytes) * 100)
		};
	} else {
		const fsStat = await statfs('/');
		const total = fsStat.blocks * fsStat.bsize;
		const free = fsStat.bavail * fsStat.bsize;
		disk = { total, free, usedPercent: total > 0 ? Math.round(((total - free) / total) * 100) : 0 };
	}

	return {
		uptimeSeconds: stats ? stats.uptimeSec : Math.floor(os.uptime()),
		load1: stats ? stats.loadavg[0] : (os.loadavg()[0] ?? 0),
		cores: stats ? stats.cpu.cores.length : os.availableParallelism(),
		disk,
		updates: agentUp ? await updatesSummary() : null,
		backupIssues: backupAttention(),
		openAlerts: openAlertCount(),
		panelUpdate: updateAttention(),
		securityFindings: agentUp ? ((await findingsNow())?.length ?? null) : null,
		selfUsage: agentUp ? await selfUsage() : null,
		install: {
			dbMigrated: isMigrated(),
			agentUp,
			agentSocketPath: config.AGENT_SOCKET
		}
	};
};
