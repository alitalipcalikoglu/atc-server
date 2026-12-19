// Client state of the background-job tray: the job list from `/api/jobs`, refreshed quietly (no
// global loader) when a job dialog opens or ends and every few seconds while something runs.
// It is also what tells the page that a job ended, whether its window is open or not.
import { invalidateAll } from '$app/navigation';
import { live } from '#lib/live.svelte.js';
import { jobsEnded, type JobSummary } from '#lib/jobs.js';
import { track } from '#lib/loading.svelte.js';

let jobs = $state.raw<JobSummary[]>([]);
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
			const res = await fetch('/api/jobs', { headers: { accept: 'application/json' } });
			if (!res.ok) return;
			const next = ((await res.json()) as { jobs: JobSummary[] }).jobs;
			if (turn < applied) return;
			applied = turn;
			const ended = loaded && jobsEnded(jobs, next);
			jobs = next;
			loaded = true;
			if (ended) {
				live.refreshed();
				void invalidateAll();
			}
		} catch {
			/* offline or signed out: keep the last list */
		}
	}
};
