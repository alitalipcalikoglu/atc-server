// Pure helpers of the background-job tray: a job's kind string (see the server modules that call
// `startJob`) mapped to a human label, and the shape the `/api/jobs` list returns.
import { jobInfo } from '#lib/job-kinds.js';
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

export type JobSummary = {
	id: string;
	kind: string;
	status: 'running' | 'ok' | 'failed';
	startedAt: string;
	finishedAt: string | null;
	error: string | null;
	/** Services it started whose health check had not settled when it ended. */
	notReady: string[];
	/** What it left undone although it ended well, as sentences. */
	warnings: string[];
	/** The user may stop it. */
	cancellable: boolean;
};

/** The jobs that ended between two lists. One that came and went unseen, or is gone, counts as well. */
export function endedJobs(
	before: readonly Pick<JobSummary, 'id' | 'status'>[],
	after: readonly Pick<JobSummary, 'id' | 'status'>[]
): string[] {
	const now = new Map(after.map((j) => [j.id, j.status]));
	const known = new Set(before.map((j) => j.id));
	return [
		...before.filter((j) => j.status === 'running' && now.get(j.id) !== 'running'),
		...after.filter((j) => j.status !== 'running' && !known.has(j.id))
	].map((j) => j.id);
}

/**
 * The panel's own update runs in the agent, not in the job registry; the tray lists it under this
 * kind with the id `panel-update:<run id>` and shows its progress instead of a job log.
 */
export const PANEL_UPDATE_KIND = 'panel.update';
/** An update that waits for running work to end (update-wait.ts). */
export const PANEL_WAIT_KIND = 'panel.update.wait';
/** One mail sent to try the way out: what the other server answered is explained. */
export const MAIL_TEST_KIND = 'mail.test';
const PANEL_UPDATE_PREFIX = 'panel-update:';
export const panelUpdateJobId = (runId: string): string => `${PANEL_UPDATE_PREFIX}${runId}`;
/** The update run behind a tray entry, or null for an ordinary job. */
export const panelUpdateRunId = (jobId: string): string | null =>
	jobId.startsWith(PANEL_UPDATE_PREFIX) ? jobId.slice(PANEL_UPDATE_PREFIX.length) : null;

/** The error of a job the user stopped; not a failure. */
export const JOB_STOPPED = 'stopped';
/** The error of a job that was running when the panel stopped. */
export const JOB_INTERRUPTED = 'interrupted';
const states: Record<JobSummary['status'], { tone: Tone; text: () => string }> = {
	running: { tone: 'info', text: m.job_running },
	ok: { tone: 'ok', text: m.job_ok },
	failed: { tone: 'err', text: m.job_failed }
};
export const jobFailed = (j: Pick<JobSummary, 'status' | 'error'>): boolean =>
	j.status === 'failed' && j.error !== JOB_STOPPED && j.error !== JOB_INTERRUPTED;
/** Badge of a job. */
export function jobState(
	j: Pick<JobSummary, 'status' | 'error'> & {
		notReady?: readonly string[];
		warnings?: readonly string[];
	}
): { tone: Tone; text: string } {
	if (j.status === 'ok' && j.warnings?.length) return { tone: 'warn', text: m.job_incomplete() };
	if (j.status === 'ok' && j.notReady?.length) return { tone: 'warn', text: m.job_not_ready() };
	if (j.status === 'failed' && j.error === JOB_INTERRUPTED)
		return { tone: 'warn', text: m.job_interrupted() };
	if (j.status === 'failed' && !jobFailed(j)) return { tone: 'muted', text: m.job_stopped() };
	const { tone, text } = states[j.status];
	return { tone, text: text() };
}

/** "docker.pull:nginx" → "İmaj indirme: nginx"; a kind this release does not know is shown as it is. */
export function jobLabel(kind: string): string {
	const known = jobInfo(kind);
	return known ? known.info.label(known.rest) : kind;
}

/** Running jobs first, then the newest finished ones. */
export function sortJobs<T extends Pick<JobSummary, 'status' | 'startedAt'>>(jobs: T[]): T[] {
	return [...jobs].sort((a, b) => {
		if ((a.status === 'running') !== (b.status === 'running'))
			return a.status === 'running' ? -1 : 1;
		return b.startedAt.localeCompare(a.startedAt);
	});
}
