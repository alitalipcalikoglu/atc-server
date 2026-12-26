// What the shared package-updates part needs (Services › Updates and the dialogs that show it):
// the cached list and the upgrade job, if one runs. Null when the agent cannot be asked.
import { runningJob } from '#lib/server/platform/jobs.js';
import { APT_JOB, listUpdates, type Updates } from '#lib/server/host/system.js';

export type SystemUpdatesView = { updates: Updates; upgradeJobId: string | null };

export async function systemUpdatesView(): Promise<SystemUpdatesView | null> {
	try {
		return { updates: await listUpdates(false), upgradeJobId: runningJob(APT_JOB)?.id ?? null };
	} catch {
		return null;
	}
}
