// Registry of long-running jobs (deploys, backups, copies, upgrades…). A job collects lines
// (capped), can be observed by any number of subscribers, and keeps its result after it ends.
// Running jobs live in memory; with a store (the panel database, set on boot) every job and its
// lines are also kept, so the tray and job windows still show them after a restart.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { JOB_STOPPED } from '#lib/jobs.js';
import { detached } from '#lib/server/platform/page-read.js';
import * as m from '#lib/paraglide/messages.js';
import { BusyError } from '#lib/server/platform/busy.js';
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
	/** The user may stop it (cancelJob). */
	cancellable: boolean;
};

export type JobEvent =
	| { type: 'line'; line: string }
	| { type: 'end'; status: Exclude<JobStatus, 'running'>; result: unknown; error: string | null };

/** Too many heavy jobs are already waiting: a new one is refused instead of joining the line. */
export class HeavyQueueFullError extends BusyError {
	constructor() {
		super(m.jobs_heavy_queue_full({ max: HEAVY_QUEUE_MAX }));
		this.name = 'HeavyQueueFullError';
	}
}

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
const unsaved = new Map<string, { job: Job; tries: number }>();
export const endRetry = { ms: 5000, tries: 60 };
let endTimer: ReturnType<typeof setTimeout> | null = null;
function saveEnd(job: Job): void {
	if (!store) return;
	try {
		store.finish(job);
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
		} else unsaved.set(job.id, { job, tries });
	}
	if (unsaved.size && !endTimer) {
		endTimer = setTimeout(saveUnsavedEnds, endRetry.ms);
		endTimer.unref();
	}
}
/** Writes the ends that wait; on a timer, and by name for a test. */
export function saveUnsavedEnds(): void {
	endTimer = null;
	for (const { job } of [...unsaved.values()]) saveEnd(job);
}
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
// ---- heavy work ----------------------------------------------------------------------------------
// Builds, backups, restores, image pulls and big file operations load the disk and the CPU. At most
// HEAVY_JOB_MAX of them run at a time; the next one waits in order, says so in its log, and can be
// stopped while it waits. A job started from inside a heavy one (a store update that backs its stack
// up first) is part of that work and never waits for a slot its parent holds.
export const HEAVY_JOB_MAX = 2;
/** Heavy jobs that may wait for a slot; one more is refused (a burst of webhooks or clicks). */
export const HEAVY_QUEUE_MAX = 16;
const HEAVY_JOB =
	/^(deploy:|backup\.(run|restore|restore-item|check|pull-dump|forget|wipe|repair)\b|db\.(dump|restore|update)\b|app\.script\b|runtime\.install\b|docker\.(pull|stack|create|recreate)\b|store\.(install|update)\b|files\.(compress|extract|copy|move)\b|apt\.upgrade\b)/;
export const isHeavyJob = (kind: string): boolean => HEAVY_JOB.test(kind);
const insideHeavy = new AsyncLocalStorage<true>();
let heavyRunning = 0;
const heavyWaiting: (() => void)[] = [];
/** Heavy jobs started but not yet in line (they ask for a slot on the next turn). */
let heavyPending = 0;

function heavySlot(emit: (line: string) => void, signal: AbortSignal): Promise<void> {
	// stopped before it got in line: an abort listener added now would never fire
	if (signal.aborted) return Promise.reject(new Error(JOB_STOPPED));
	if (heavyRunning < HEAVY_JOB_MAX) {
		heavyRunning++;
		return Promise.resolve();
	}
	emit(`waiting: ${heavyRunning} other heavy jobs are running`);
	return new Promise((done, fail) => {
		const go = (): void => {
			signal.removeEventListener('abort', stop);
			emit('started');
			done();
		};
		const stop = (): void => {
			const i = heavyWaiting.indexOf(go);
			if (i >= 0) heavyWaiting.splice(i, 1);
			fail(new Error(JOB_STOPPED));
		};
		signal.addEventListener('abort', stop, { once: true });
		heavyWaiting.push(go);
	});
}
/** Heavy jobs running and waiting for a slot (the Server page). */
export const heavyJobs = (): { running: number; waiting: number } => ({
	running: heavyRunning,
	waiting: heavyWaiting.length + heavyPending
});
function freeHeavySlot(): void {
	// the slot passes straight to the next in line
	const next = heavyWaiting.shift();
	if (next) next();
	else heavyRunning = Math.max(0, heavyRunning - 1);
}

/** Runs `run` in a heavy slot when its kind is heavy and it is not part of another heavy job. */
async function inSlot<T>(
	kind: string,
	emit: (line: string) => void,
	signal: AbortSignal,
	run: () => Promise<T>,
	urgent = false
): Promise<T> {
	const heavy = !urgent && isHeavyJob(kind) && !insideHeavy.getStore();
	if (heavy) heavyPending = Math.max(0, heavyPending - 1);
	// stopped before it began (in the turn it was started): the work never starts
	if (signal.aborted) throw new Error(JOB_STOPPED);
	if (!heavy) return run();
	await heavySlot(emit, signal);
	try {
		// stopped in the same turn the slot came free: the work does not start
		if (signal.aborted) throw new Error(JOB_STOPPED);
		return await insideHeavy.run(true, run);
	} finally {
		freeHeavySlot();
	}
}

/**
 * Throws what `startJob` would throw for a line that is full, before the caller makes anything a
 * job that cannot start would leave behind.
 */
export function needHeavyPlace(kind: string): void {
	needOpen();
	if (
		isHeavyJob(kind) &&
		!insideHeavy.getStore() &&
		heavyRunning + heavyWaiting.length + heavyPending >= HEAVY_JOB_MAX + HEAVY_QUEUE_MAX
	)
		throw new HeavyQueueFullError();
}

export function startJob(
	kind: string,
	run: (emit: (line: string) => void, signal: AbortSignal) => Promise<unknown>,
	/** `urgent`: small work a server in trouble waits for (going back to a release); never in line. */
	opts: { exclusive?: boolean; cancellable?: boolean; urgent?: boolean } = {}
): Job {
	needOpen();
	const running = runningJob(kind);
	if (opts.exclusive && running) throw new JobConflictError(kind, running.id);
	if (!opts.urgent && isHeavyJob(kind) && !insideHeavy.getStore()) {
		// counted at once: a burst started in one turn cannot slip past the limit
		if (heavyRunning + heavyWaiting.length + heavyPending >= HEAVY_JOB_MAX + HEAVY_QUEUE_MAX)
			throw new HeavyQueueFullError();
		heavyPending++;
	}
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
	stored((s) => s.insert(job), job.id);
	const controller = new AbortController();
	if (job.cancellable) stops.set(job.id, controller);
	bySignal.set(controller.signal, job);
	// lines not written yet, and the sequence number of the first of them
	let pending: string[] = [];
	let written = 0;
	// characters held in job.lines
	let chars = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = (): void => {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!pending.length) return;
		const batch = pending;
		pending = [];
		// the database keeps what memory keeps: the same tail of lines
		stored((s) => s.append(job.id, written, batch, Math.max(1, job.lines.length)), job.id);
		written += batch.length;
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
		flush();
		saveEnd(job);
		notify(job.id, { type: 'end', status, result, error });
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
			inSlot(kind, emit, controller.signal, () => run(emit, controller.signal), opts.urgent)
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
	return new Promise((done, fail) => {
		observeJob(job.id, (e) => {
			if (e.type === 'line') emit(e.line);
			else if (e.status === 'ok') done(e.result);
			else fail(new Error(e.error ?? e.status));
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
	heavyRunning = 0;
	heavyPending = 0;
	heavyWaiting.length = 0;
	jobs.clear();
	stops.clear();
	listeners.clear();
	unsaved.clear();
	storeFailed.clear();
	if (endTimer) clearTimeout(endTimer);
	endTimer = null;
}
