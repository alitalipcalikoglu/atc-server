// Registry of long-running jobs (deploys, backups, copies, upgrades…). A job collects lines
// (capped), can be observed by any number of subscribers, and keeps its result after it ends.
// Running jobs live in memory; with a store (the panel database, set on boot) every job and its
// lines are also kept, so the tray and job windows still show them after a restart.
import type { JobKind } from '#lib/job-kinds.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { JOB_STOPPED } from '#lib/jobs.js';
import { detached } from '#lib/server/platform/page-read.js';
import { inSlot, noteHeavyJob, resetHeavyJobs } from '#lib/server/platform/heavy-jobs.js';
import { needOpen } from '#lib/server/platform/new-work.js';
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';

export const JOB_MAX_LINES = 2000;
/** A longer line (a minified bundle, a progress bar without newlines) is cut here. */
export const JOB_MAX_LINE_CHARS = 2048;
/** What one job's log may hold, whatever the line count: a noisy build keeps only its tail. */
export const JOB_MAX_CHARS = 256 * 1024;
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
	/** Services it started whose health check had not settled when it ended (`noteNotReady`). */
	notReady: string[];
	/** What it left undone although it ended well, as sentences (`noteWarnings`). */
	warnings: string[];
	/** The user may stop it (cancelJob). */
	cancellable: boolean;
};

export type JobEvent =
	| { type: 'line'; line: string }
	| ({ type: 'end'; status: Exclude<JobStatus, 'running'> } & Pick<
			Job,
			'result' | 'error' | 'notReady' | 'warnings'
	  >);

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
	/** The record of a running job; one that is there stays as it is. */
	insert(job: Job): void;
	/** Lines `from`… (0-based sequence numbers) of a running job; keeps the newest `max`. */
	append(id: string, from: number, lines: readonly string[], max: number): void;
	/** Throws when the job has no record. */
	finish(job: Job): void;
	get(id: string): Job | undefined;
	/** The jobs that run, then those that ended last, newest first. */
	list(limit: number): Job[];
};
let store: JobStore | null = null;
/** Sets (or with null removes) the store; the panel sets the database store on boot. */
export const setJobStore = (s: JobStore | null): void => {
	store = s;
};
/** The jobs whose record could not be written, said once a job and not once a line. */
const storeFailed = new Set<string>();
const storeTrouble = (id: string, err: unknown): void => {
	if (storeFailed.has(id)) return;
	if (storeFailed.size > 500) storeFailed.clear();
	storeFailed.add(id);
	log.warn({ job: id, err: errMessage(err) }, 'jobs: the record of a job could not be written');
};
const stored = <T>(fn: (s: JobStore) => T, id = ''): T | undefined => {
	if (!store) return undefined;
	try {
		return fn(store);
	} catch (err) {
		// the job bookkeeping in memory goes on when the database cannot be written
		storeTrouble(id, err);
		return undefined;
	}
};

/**
 * The ends that could not be written. Left alone, the row stays `running` and the next start of
 * the panel calls a job that went well "interrupted": they are tried again.
 */
const unsaved = new Map<string, { job: Job; write: () => void; tries: number }>();
export const endRetry = { ms: 5000, tries: 60 };
let endTimer: ReturnType<typeof setTimeout> | null = null;
/** `write`: everything of the job that is not in the database yet, its end last. */
function saveEnd(job: Job, write: () => void): void {
	if (!store) return;
	try {
		write();
		unsaved.delete(job.id);
		storeFailed.delete(job.id);
	} catch (err) {
		storeTrouble(job.id, err);
		const tries = (unsaved.get(job.id)?.tries ?? 0) + 1;
		if (tries > endRetry.tries) {
			unsaved.delete(job.id);
			log.error(
				{ job: job.id, kind: job.kind, status: job.status },
				'jobs: the end of a job was never written; it will show as interrupted'
			);
		} else unsaved.set(job.id, { job, write, tries });
	}
	if (unsaved.size && !endTimer) {
		endTimer = setTimeout(saveUnsavedEnds, endRetry.ms);
		endTimer.unref();
	}
}
/** Writes the ends that wait; on a timer, and by name for a test. */
export function saveUnsavedEnds(): void {
	endTimer = null;
	for (const { job, write } of [...unsaved.values()]) saveEnd(job, write);
}
/** Lines are written in batches, not one statement per line. */
const FLUSH_MS = 300;
/** The wait before lines the database refused are written again. */
const FLUSH_AGAIN_MS = 5000;

const jobs = new Map<string, Job>();
const stops = new Map<string, AbortController>();
const listeners = new Map<string, Set<(e: JobEvent) => void>>();

function prune(): void {
	// by their end: a job of many hours is older than the short ones that ended before it
	const finished = [...jobs.values()]
		.filter((j) => j.status !== 'running')
		.sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''));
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
		({ id, kind, startedAt, finishedAt, status, error, notReady, warnings, cancellable }) => ({
			id,
			kind,
			startedAt,
			finishedAt,
			status,
			error,
			notReady,
			warnings,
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
export const startJob = (kind: JobKind, ...rest: StartRest): Job => startAnyJob(kind, ...rest);
type StartRest = Parameters<typeof startAnyJob> extends [string, ...infer R] ? R : never;
/** The same for a kind of no list: what the tests of the job runner start. */
export function startAnyJob(
	kind: string,
	run: (emit: (line: string) => void, signal: AbortSignal) => Promise<unknown>,
	/** `urgent`: small work a server in trouble waits for (going back to a release); never in line. */
	opts: { exclusive?: boolean; cancellable?: boolean; urgent?: boolean } = {}
): Job {
	needOpen();
	const running = runningJob(kind);
	if (opts.exclusive && running) throw new JobConflictError(kind, running.id);
	if (!opts.urgent) noteHeavyJob(kind);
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
		notReady: [],
		warnings: [],
		cancellable: opts.cancellable ?? false
	};
	jobs.set(job.id, job);
	let recorded = stored((s) => (s.insert(job), true), job.id) ?? false;
	const controller = new AbortController();
	if (job.cancellable) stops.set(job.id, controller);
	bySignal.set(controller.signal, job);
	// lines not written yet, and the sequence number of the first of them
	let pending: string[] = [];
	let written = 0;
	// characters held in job.lines
	let chars = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	/** Writes what the database does not have yet, the record first; throws when it refuses. */
	const write = (): void => {
		if (!store) return;
		if (!recorded) store.insert(job);
		recorded = true;
		if (!pending.length) return;
		// the database keeps what memory keeps: the same tail of lines
		store.append(job.id, written, pending, Math.max(1, job.lines.length));
		written += pending.length;
		pending = [];
	};
	const flush = (): void => {
		if (timer) clearTimeout(timer);
		timer = null;
		try {
			write();
		} catch (err) {
			// the lines stay, as many as memory keeps, and go with the next ones or a while later
			storeTrouble(job.id, err);
			timer = setTimeout(flush, FLUSH_AGAIN_MS);
			timer.unref();
		}
	};
	const emit = (said: string): void => {
		if (job.status !== 'running') return;
		// build tools colour their lines for a terminal: here the codes would be read as text
		const raw = stripVTControlCharacters(said);
		const line = raw.length > JOB_MAX_LINE_CHARS ? `${raw.slice(0, JOB_MAX_LINE_CHARS)} …` : raw;
		if (store) {
			pending.push(line);
			timer ??= setTimeout(flush, FLUSH_MS);
		}
		job.lines.push(line);
		chars += line.length;
		let drop = 0;
		while (
			job.lines.length - drop > 1 &&
			(job.lines.length - drop > JOB_MAX_LINES || chars > JOB_MAX_CHARS)
		)
			chars -= job.lines[drop++]?.length ?? 0;
		if (drop) {
			job.lines.splice(0, drop);
			job.dropped += drop;
		}
		// lines dropped before they were written are never written (a burst between two flushes)
		if (pending.length > job.lines.length) {
			const skip = pending.length - job.lines.length;
			pending.splice(0, skip);
			written += skip;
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
		if (timer) clearTimeout(timer);
		timer = null;
		saveEnd(job, () => {
			write();
			store?.finish(job);
		});
		const { notReady, warnings } = job;
		notify(job.id, { type: 'end', status, result, error, notReady, warnings });
		for (const fn of jobHooks.finished) {
			// a hook must not break the job bookkeeping, and must not fail unseen either: the next
			// deploy in the line is started by one
			const failed = (err: unknown): void =>
				log.warn(
					{ job: job.id, kind: job.kind, err: errMessage(err) },
					'jobs: what follows the end of a job failed'
				);
			try {
				const r: unknown = fn(job);
				if (r instanceof Promise) r.catch(failed);
			} catch (err) {
				failed(err);
			}
		}
		prune();
	};
	// a job outlives the request that started it
	void detached(() =>
		Promise.resolve().then(() =>
			inSlot(
				kind,
				emit,
				controller.signal,
				() => inJob.run(job, () => run(emit, controller.signal)),
				opts.urgent
			)
		)
	).then(
		(result) => finish('ok', result ?? null, null),
		(err: unknown) => finish('failed', null, errMessage(err))
	);
	return job;
}

/**
 * Called from inside a job with the signal it was given: from here on it cannot be stopped. Work
 * that waits and prepares (a place in the line, images on their way) can be given up; once what
 * runs is being changed, stopping half way would leave some of it new and some of it old.
 */
export function noStopFromHere(signal: AbortSignal): void {
	const job = bySignal.get(signal);
	if (!job || job.status !== 'running') return;
	job.cancellable = false;
	stops.delete(job.id);
}
/** The job the running code belongs to. */
const inJob = new AsyncLocalStorage<Job>();
function addNotReady(job: Job | undefined, services: readonly string[]): void {
	if (job) job.notReady = [...new Set([...job.notReady, ...services])];
}
/**
 * Called from inside a job that started services which run but have not said yet that they are well:
 * the job ends as done, and shows them. A job that followed this one shows them too.
 */
export const noteNotReady = (services: readonly string[]): void =>
	addNotReady(inJob.getStore(), services);
function addWarnings(job: Job | undefined, lines: readonly string[]): void {
	if (job) job.warnings = [...new Set([...job.warnings, ...lines])];
}
/**
 * Called from inside a job that did its work but had to leave something out: it ends as done, and
 * says what is missing where the outcome is read, not only in the lines of its log.
 */
export const noteWarnings = (lines: readonly string[]): void =>
	addWarnings(inJob.getStore(), lines);
const bySignal = new WeakMap<AbortSignal, Job>();

/** Asks a running job to stop; false when it has ended or cannot be stopped. */
export function cancelJob(id: string): boolean {
	const stop = stops.get(id);
	if (!stop) return false;
	stop.abort();
	return true;
}

/**
 * Replays existing lines to `fn`, then follows. Returns the unsubscribe function. With `replay` the
 * lines that exist are handed over as one list (a copy of the list, not of the lines) instead of one
 * by one: an event stream gives them to its client as it reads (sse.ts).
 */
export function observeJob(
	id: string,
	fn: (e: JobEvent) => void,
	replay?: (lines: readonly string[]) => void
): (() => void) | null {
	const job = getJob(id);
	if (!job) return null;
	if (replay) replay([...job.lines]);
	else for (const line of job.lines) fn({ type: 'line', line });
	if (job.status !== 'running') {
		const { status, result, error, notReady, warnings } = job;
		fn({ type: 'end', status, result, error, notReady, warnings });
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

/** How long an action waits for its job before the page follows it in the job window instead. */
export const QUICK_MS = 1500;

/**
 * Work that may take long runs as a job; the action waits a moment for it. Finished: nothing more to
 * say (a failure is thrown, as if it ran in the request). Still running: its id, and `inTray` so the
 * page opens the job window on it, where it shows its progress and can be stopped.
 */
export async function handOver(
	job: Job,
	ms = QUICK_MS
): Promise<{ jobId?: string; inTray?: true }> {
	await settled(job.id, ms);
	if (job.status === 'failed') throw new Error(job.error ?? 'failed');
	return job.status === 'running' ? { jobId: job.id, inTray: true } : {};
}

/** Waits for a job started by another one: its lines go to `emit`, its failure is thrown. */
export function follow(job: Job, emit: (line: string) => void): Promise<unknown> {
	const outer = inJob.getStore();
	return new Promise((done, fail) => {
		observeJob(job.id, (e) => {
			if (e.type === 'line') emit(e.line);
			else if (e.status === 'ok') {
				addNotReady(outer, e.notReady);
				addWarnings(outer, e.warnings);
				done(e.result);
			} else fail(new Error(e.error ?? e.status));
		});
	});
}

/**
 * Starts a job and settles when it ends, for a caller that must know the outcome (a scheduled run
 * is written down as done when its job ends, not when it was handed over). Its failure, or why it
 * could not start (a conflict, the heavy line full), is thrown.
 */
export async function untilDone(start: () => Job): Promise<unknown> {
	return follow(start(), () => undefined);
}

/** Test hook. */
export function resetJobs(): void {
	resetHeavyJobs();
	jobs.clear();
	stops.clear();
	listeners.clear();
	unsaved.clear();
	storeFailed.clear();
	if (endTimer) clearTimeout(endTimer);
	endTimer = null;
}
