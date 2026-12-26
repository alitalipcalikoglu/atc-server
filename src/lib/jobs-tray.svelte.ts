// Client state of the background-job tray: the job list from `/api/jobs`, refreshed quietly (no
// global loader) when a job dialog opens or ends and every few seconds while something runs.
// It is also what tells the page that a job ended, whether its window is open or not.
import type { Replies } from '#lib/api-replies.js';
import { getJson } from '#lib/get-json.js';
import { jobIdOf } from '#lib/job-id.js';
import { live } from '#lib/live.svelte.js';
import { endedJobs, type JobSummary } from '#lib/jobs.js';
import { track } from '#lib/loading.svelte.js';

let jobs = $state.raw<JobSummary[]>([]);
/** The job window: open or not, the job chosen in it, and the one on top when it opened. */
export const trayWindow = $state({
	open: false,
	picked: null as string | null,
	first: null as string | null
});
let loaded = $state(false);
/** Lists are applied in the order they were asked for; a late one is dropped. */
let asked = 0;
let applied = 0;

export const jobsTray = {
	get jobs() {
		return jobs;
	},
	get loaded() {
		return loaded;
	},
	/** Opens the job window on one job. */
	show(id: string): void {
		trayWindow.picked = id;
		trayWindow.first = id;
		trayWindow.open = true;
		void this.refresh();
	},
	get running() {
		return jobs.filter((j) => j.status === 'running').length;
	},
	/** Asks the server to stop a job; its end arrives through its stream. */
	async cancel(id: string): Promise<boolean> {
		try {
			return (await track(fetch(`/api/jobs/${id}/cancel`, { method: 'POST' }))).ok;
		} catch {
			return false;
		}
	},
	async refresh(): Promise<void> {
		const turn = ++asked;
		try {
			const { jobs: next } = await getJson<Replies['jobs']>('/api/jobs', { quiet: true });
			if (turn < applied) return;
			applied = turn;
			const ended = loaded ? endedJobs(jobs, next) : [];
			jobs = next;
			loaded = true;
			live.jobsEnded(ended);
		} catch {
			/* offline or signed out: keep the last list */
		}
	}
};

/**
 * An action answered that its work goes on as a job (`inTray`): the job window opens on it, where
 * it shows its progress and can be stopped. True when it did.
 */
export function followJob(data: Record<string, unknown> | undefined): boolean {
	const id = data?.inTray === true ? jobIdOf(data) : null;
	if (!id) return false;
	jobsTray.show(id);
	return true;
}
