import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { config } from '#lib/server/config.js';
import { isMigrated } from '#lib/server/db/index.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const fsStat = await statfs('/');
	const total = fsStat.blocks * fsStat.bsize;
	const free = fsStat.bavail * fsStat.bsize;
	return {
		uptimeSeconds: Math.floor(os.uptime()),
		load1: os.loadavg()[0] ?? 0,
		cores: os.availableParallelism(),
		disk: { total, free, usedPercent: total > 0 ? Math.round(((total - free) / total) * 100) : 0 },
		install: {
			dbMigrated: isMigrated(),
			agentSocket: existsSync(config.AGENT_SOCKET),
			agentSocketPath: config.AGENT_SOCKET
		}
	};
};
