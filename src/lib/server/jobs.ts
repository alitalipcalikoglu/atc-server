// Registry of long-running jobs (deploys, backups, copies, upgrades…). A job collects lines
// (capped), can be observed by any number of subscribers, and keeps its result after it ends.
// Running jobs live in memory; with a store (the panel database, set on boot) every job and its
// lines are also kept, so the tray and job windows still show them after a restart.
import { randomUUID } from 'node:crypto';
import { JOB_STOPPED } from '#lib/jobs.js';
import { detached } from '#lib/server/page-read.js';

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
	/** The user may stop it (cancelJob). */
	cancellable: boolean;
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

/** Where jobs are kept beyond this process; see `job-store.ts`. */
export type JobStore = {
	insert(job: Job): void;
	/** Lines `from`… (0-based sequence numbers) of a running job; keeps the newest `max`. */
	append(id: string, from: number, lines: readonly string[], max: number): void;
	finish(job: Job): void;
	get(id: string): Job | undefined;
	/** The newest jobs, newest first. */
	list(limit: number): Job[];
};
let store: JobStore | null = null;
/** Sets (or with null removes) the store; the panel sets the database store on boot. */
export const setJobStore = (s: JobStore | null): void => {
	store = s;
};
const stored = <T>(fn: (s: JobStore) => T): T | undefined => {
	if (!store) return undefined;
	try {
		return fn(store);
	} catch {
		// the job bookkeeping in memory goes on when the database cannot be written
		return undefined;
	}
};
/** Lines are written in batches, not one statement per line. */
const FLUSH_MS = 300;

const jobs = new Map<string, Job>();
const stops = new Map<string, AbortController>();
const listeners = new Map<string, Set<(e: JobEvent) => void>>();

function prune(): void {
	const finished = [...jobs.values()].filter((j) => j.status !== 'running');
	for (const j of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
		jobs.delete(j.id);
		listeners.delete(j.id);
	}
}

const notify = (id: string, e: JobEvent): void => listeners.get(id)?.forEach((fn) => fn(e));

export const getJob = (id: string): Job | undefined => jobs.get(id) ?? stored((s) => s.get(id));

/** Every retained job without its lines, for the background-job tray. */
export const listJobs = (): Omit<Job, 'lines' | 'dropped' | 'result'>[] => {
	const live = [...jobs.values()];
	const seen = new Set(live.map((j) => j.id));
	const kept = (stored((s) => s.list(KEEP_FINISHED)) ?? []).filter((j) => !seen.has(j.id));
	return [...kept.reverse(), ...live].map(
		({ id, kind, startedAt, finishedAt, status, error, cancellable }) => ({
			id,
			kind,
			startedAt,
			finishedAt,
			status,
			error,
			cancellable
		})
	);
};
export const runningJob = (kind: string): Job | undefined =>
	[...jobs.values()].find((j) => j.kind === kind && j.status === 'running');

/** Called with every job that ends (ok or failed); caches keyed on what a job changes drop here. */
export const jobHooks: { finished: ((job: Job) => void)[] } = { finished: [] };

/**
 * Starts `run` in the background and returns the job at once. `emit` appends an output line.
 * `run` gets a signal that fires when a `cancellable` job is stopped.
 * With `exclusive`, throws JobConflictError while another job of the same kind is running.
 */
export function startJob(
	kind: string,
	run: (emit: (line: string) => void, signal: AbortSignal) => Promise<unknown>,
	opts: { exclusive?: boolean; cancellable?: boolean } = {}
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
		error: null,
		cancellable: opts.cancellable ?? false
	};
	jobs.set(job.id, job);
	stored((s) => s.insert(job));
	const controller = new AbortController();
	if (job.cancellable) stops.set(job.id, controller);
	// lines not written yet, and the sequence number of the first of them
	let pending: string[] = [];
	let written = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = (): void => {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!pending.length) return;
		const batch = pending;
		pending = [];
		stored((s) => s.append(job.id, written, batch, JOB_MAX_LINES));
		written += batch.length;
	};
	const emit = (line: string): void => {
		if (job.status !== 'running') return;
		if (store) {
			pending.push(line);
			timer ??= setTimeout(flush, FLUSH_MS);
		}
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
		// what a stopped job threw on its way out says nothing: the user stopped it
		if (status === 'failed' && controller.signal.aborted) error = JOB_STOPPED;
		job.error = error;
		job.finishedAt = new Date().toISOString();
		job.cancellable = false;
		stops.delete(job.id);
		flush();
		stored((s) => s.finish(job));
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
	// a job outlives the request that started it
	void detached(() => Promise.resolve().then(() => run(emit, controller.signal))).then(
		(result) => finish('ok', result ?? null, null),
		(err: unknown) => finish('failed', null, err instanceof Error ? err.message : String(err))
	);
	return job;
}

/** Asks a running job to stop; false when it has ended or cannot be stopped. */
export function cancelJob(id: string): boolean {
	const stop = stops.get(id);
	if (!stop) return false;
	stop.abort();
	return true;
}

/** Replays existing lines to `fn`, then follows. Returns the unsubscribe function. */
export function observeJob(id: string, fn: (e: JobEvent) => void): (() => void) | null {
	const job = getJob(id);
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

/** Waits for a job started by another one: its lines go to `emit`, its failure is thrown. */
export function follow(job: Job, emit: (line: string) => void): Promise<unknown> {
	return new Promise((done, fail) => {
		observeJob(job.id, (e) => {
			if (e.type === 'line') emit(e.line);
			else if (e.status === 'ok') done(e.result);
			else fail(new Error(e.error ?? e.status));
		});
	});
}

/** Test hook. */
export function resetJobs(): void {
	jobs.clear();
	stops.clear();
	listeners.clear();
}
