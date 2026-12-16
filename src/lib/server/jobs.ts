// In-memory registry of long-running jobs (apt upgrade now; deploys later). A job collects lines
// (capped), can be observed by any number of subscribers, and keeps its result after it ends.
import { randomUUID } from 'node:crypto';

export const JOB_MAX_LINES = 2000;
const KEEP_FINISHED = 20;

export type JobStatus = 'running' | 'ok' | 'failed';
export type Job = {
	id: string;
	kind: string;
	startedAt: string;
	finishedAt: string | null;
	status: JobStatus;
	/** Retained lines; the oldest are dropped past JOB_MAX_LINES. */
	lines: string[];
	/** Number of lines dropped from the front. */
	dropped: number;
	result: unknown;
	error: string | null;
};

export type JobEvent =
	| { type: 'line'; line: string }
	| { type: 'end'; status: Exclude<JobStatus, 'running'>; result: unknown; error: string | null };

export class JobConflictError extends Error {
	constructor(
		public readonly kind: string,
		public readonly jobId: string
	) {
		super(`a ${kind} job is already running`);
		this.name = 'JobConflictError';
	}
}

const jobs = new Map<string, Job>();
const listeners = new Map<string, Set<(e: JobEvent) => void>>();

function prune(): void {
	const finished = [...jobs.values()].filter((j) => j.status !== 'running');
	for (const j of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
		jobs.delete(j.id);
		listeners.delete(j.id);
	}
}

const notify = (id: string, e: JobEvent): void => listeners.get(id)?.forEach((fn) => fn(e));

export const getJob = (id: string): Job | undefined => jobs.get(id);

/** Every retained job without its lines, for the background-job tray. */
export const listJobs = (): Omit<Job, 'lines' | 'dropped' | 'result'>[] =>
	[...jobs.values()].map(({ id, kind, startedAt, finishedAt, status, error }) => ({
		id,
		kind,
		startedAt,
		finishedAt,
		status,
		error
	}));
export const runningJob = (kind: string): Job | undefined =>
	[...jobs.values()].find((j) => j.kind === kind && j.status === 'running');

/**
 * Starts `run` in the background and returns the job at once. `emit` appends an output line.
 * With `exclusive`, throws JobConflictError while another job of the same kind is running.
 */
/** Called with every job that ends (ok or failed); caches keyed on what a job changes drop here. */
export const jobHooks: { finished: ((job: Job) => void)[] } = { finished: [] };

export function startJob(
	kind: string,
	run: (emit: (line: string) => void) => Promise<unknown>,
	opts: { exclusive?: boolean } = {}
): Job {
	const running = runningJob(kind);
	if (opts.exclusive && running) throw new JobConflictError(kind, running.id);
	const job: Job = {
		id: randomUUID(),
		kind,
		startedAt: new Date().toISOString(),
		finishedAt: null,
		status: 'running',
		lines: [],
		dropped: 0,
		result: null,
		error: null
	};
	jobs.set(job.id, job);
	const emit = (line: string): void => {
		if (job.status !== 'running') return;
		job.lines.push(line);
		if (job.lines.length > JOB_MAX_LINES) {
			job.lines.splice(0, job.lines.length - JOB_MAX_LINES);
			job.dropped++;
		}
		notify(job.id, { type: 'line', line });
	};
	const finish = (status: 'ok' | 'failed', result: unknown, error: string | null): void => {
		job.status = status;
		job.result = result;
		job.error = error;
		job.finishedAt = new Date().toISOString();
		notify(job.id, { type: 'end', status, result, error });
		for (const fn of jobHooks.finished) {
			try {
				fn(job);
			} catch {
				// a hook must not break the job bookkeeping
			}
		}
		prune();
	};
	void Promise.resolve()
		.then(() => run(emit))
		.then(
			(result) => finish('ok', result ?? null, null),
			(err: unknown) => finish('failed', null, err instanceof Error ? err.message : String(err))
		);
	return job;
}

/** Replays existing lines to `fn`, then follows. Returns the unsubscribe function. */
export function observeJob(id: string, fn: (e: JobEvent) => void): (() => void) | null {
	const job = jobs.get(id);
	if (!job) return null;
	for (const line of job.lines) fn({ type: 'line', line });
	if (job.status !== 'running') {
		fn({ type: 'end', status: job.status, result: job.result, error: job.error });
		return () => {};
	}
	let set = listeners.get(id);
	if (!set) listeners.set(id, (set = new Set()));
	set.add(fn);
	return () => set.delete(fn);
}

/** Resolves when the job ends or after `ms`: a quick job is answered at once, a long one is watched. */
export function settled(id: string, ms: number): Promise<void> {
	return new Promise((done) => {
		const timer = setTimeout(done, ms);
		observeJob(id, (e) => {
			if (e.type !== 'end') return;
			clearTimeout(timer);
			done();
		});
	});
}

/** Test hook. */
export function resetJobs(): void {
	jobs.clear();
	listeners.clear();
}
