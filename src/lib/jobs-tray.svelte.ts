// Client state of the background-job tray: the job list from `/api/jobs`, refreshed quietly (no
// global loader) when a job dialog opens or ends and every few seconds while something runs.
import type { JobSummary } from '#lib/jobs.js';

let jobs = $state.raw<JobSummary[]>([]);
let loaded = $state(false);

export const jobsTray = {
	get jobs() {
		return jobs;
	},
	get loaded() {
		return loaded;
	},
	get running() {
		return jobs.filter((j) => j.status === 'running').length;
	},
	async refresh(): Promise<void> {
		try {
			const res = await fetch('/api/jobs', { headers: { accept: 'application/json' } });
			if (!res.ok) return;
			jobs = ((await res.json()) as { jobs: JobSummary[] }).jobs;
			loaded = true;
		} catch {
			/* offline or signed out: keep the last list */
		}
	}
};
