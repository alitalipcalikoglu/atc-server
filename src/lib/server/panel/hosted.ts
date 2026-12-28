// What the home page says about the user's own things: whether the apps run, the watched addresses
// answer and the last backup went well. Everything here is known already or read from a short cache.
import { appProcesses } from '#lib/server/apps/app-runtime.js';
import { listApps } from '#lib/server/apps/apps.js';
import { lastBackup } from '#lib/server/backup/backup-runs.js';
import { listChecks } from '#lib/server/uptime/checks.js';
import { getDb, type Db } from '#lib/server/db/index.js';

/** So many names are written out; the rest are on the page itself. */
const NAMES = 3;
const some = (names: string[]) => ({ count: names.length, names: names.slice(0, NAMES) });

export type Hosted = Awaited<ReturnType<typeof hosted>>;

export async function hosted(agentUp: boolean, db: Db = getDb()) {
	const rows = listApps(db);
	const processes =
		agentUp && rows.length ? await appProcesses(rows.map((a) => a.id)).catch(() => null) : null;
	// one that was never deployed or was stopped by hand is off, not in trouble
	const down = rows.filter(
		(a) => a.processExpected === true && a.currentRelease && !isUp(processes?.get(a.id)?.status)
	);
	const checks = listChecks(db).filter((c) => c.enabled && c.targetOn);
	const last = lastBackup(db);
	return {
		/** Null: pm2 could not be asked. */
		apps:
			rows.length && !processes
				? null
				: {
						running: rows.filter((a) => isUp(processes?.get(a.id)?.status)).length,
						total: rows.length,
						down: some(down.map((a) => a.name))
					},
		watched: {
			total: checks.length,
			down: some(checks.filter((c) => c.state === 'down').map((c) => c.name || c.url))
		},
		backup: last ? { status: last.status, error: last.error, startedAt: last.startedAt } : null
	};
}

const isUp = (status: string | undefined): boolean => status === 'online' || status === 'launching';
