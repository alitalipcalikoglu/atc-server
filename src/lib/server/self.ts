// What ATC Server itself costs the machine, for the Server page: the panel's and the agent's
// memory and event loop delay, the panel database on disk, and the heavy jobs at work or waiting.
import { stat } from 'node:fs/promises';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { heavyJobs } from '#lib/server/jobs.js';
import { selfUsage } from '#lib/shared/node/self-usage.js';
import type { SelfUsage } from '#lib/shared/agent/ops.js';

export type SelfView = {
	panel: SelfUsage;
	/** null when the agent did not answer, or is older than the panel (no figures). */
	agent: SelfUsage | null;
	dbBytes: number | null;
	walBytes: number | null;
	heavyRunning: number;
	heavyWaiting: number;
};

const size = (path: string) =>
	stat(path).then(
		(s) => s.size,
		() => null
	);

export async function loadSelf(): Promise<SelfView> {
	const db = config.DATABASE_URL;
	const [ping, dbBytes, walBytes] = await Promise.all([
		agent.call('agent.ping', {}, { timeoutMs: 3000 }).catch(() => null),
		size(db),
		size(`${db}-wal`)
	]);
	const heavy = heavyJobs();
	return {
		panel: selfUsage(),
		agent: ping?.usage ?? null,
		dbBytes,
		walBytes,
		heavyRunning: heavy.running,
		heavyWaiting: heavy.waiting
	};
}
