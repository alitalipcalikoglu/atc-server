// Which checks are due, and how many of them are asked at a time.
import { type Db, getDb } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { fire, isOpen, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import {
	getCheck,
	listChecks,
	syncChecks,
	type UptimeCheckRow
} from '#lib/server/uptime/checks.js';
import { pruneSamples, rollupHours } from '#lib/server/uptime/history.js';
import { defaultProber, type Prober, runCheck, watchDns } from '#lib/server/uptime/probe.js';

/** Checks run side by side: this many normally... */
export const UPTIME_PARALLEL = 6;
/**
 * ...and up to this many while a long queue waits (many targets, or targets that do not answer and
 * hold a worker for their whole timeout). A probe in flight is one socket and a few kilobytes.
 */
export const UPTIME_MAX_PARALLEL = 100;
/** One more worker for every this many checks waiting or running, between the two limits. */
const CHECKS_PER_WORKER = 5;

/** How many checks may run at once with `backlog` checks queued or running. */
export const uptimePoolSize = (backlog: number): number =>
	Math.min(UPTIME_MAX_PARALLEL, Math.max(UPTIME_PARALLEL, Math.ceil(backlog / CHECKS_PER_WORKER)));

/** What each of the last 60 minutes saw: the longest wait, and runs that waited a whole interval. */
type QueueMinute = { at: number; maxMs: number; late: number };
const queueMinutes: QueueMinute[] = [];
function noteWait(ms: number, intervalMin: number, at: number): void {
	const minute = Math.floor(at / 60_000);
	let m = queueMinutes.at(-1);
	if (!m || m.at !== minute) {
		queueMinutes.push((m = { at: minute, maxMs: 0, late: 0 }));
		while (queueMinutes[0].at < minute - 60) queueMinutes.shift();
	}
	m.maxMs = Math.max(m.maxMs, ms);
	if (ms > intervalMin * 60_000) m.late++;
}

export type UptimeQueue = { waiting: number; running: number; maxDelayMs: number };
/** Checks waiting and running now, and the longest any waited for its turn in the last hour. */
export function uptimeQueue(now = Date.now()): UptimeQueue {
	const since = Math.floor(now / 60_000) - 60;
	const oldest = waiting[0] ? now - waiting[0].queuedAt : 0;
	return {
		waiting: waiting.length,
		running: workers,
		maxDelayMs: Math.max(oldest, ...queueMinutes.filter((m) => m.at >= since).map((m) => m.maxMs))
	};
}

/** Tells when checks wait longer than their own interval: the monitoring no longer keeps up. */
export function watchQueue(db: Db = getDb(), now = Date.now()): void {
	const recent = queueMinutes.filter((m) => m.at >= Math.floor(now / 60_000) - 10);
	const late = recent.reduce((n, m) => n + m.late, 0);
	if (late > 0)
		fire(
			'uptime.late',
			'queue',
			{
				severity: 'warning',
				title: say('uptime_late', { count: late }),
				body: say('uptime_late_body', {
					minutes: Math.ceil(Math.max(...recent.map((m) => m.maxMs)) / 60_000)
				}),
				data: { late }
			},
			{ db }
		);
	else if (isOpen('uptime.late', 'queue', db))
		resolve('uptime.late', 'queue', { title: say('uptime_late_over') }, { db });
}

/** A target that is down and does not answer at all is asked at most this far apart. */
export const UPTIME_BACKOFF_MAX_MIN = 15;

/**
 * Minutes until the check runs again. A target that is down and lets every request run into its
 * timeout holds a worker for the whole timeout: hundreds of those would fill the pool every minute
 * and make the live ones late. Such a check waits twice as long after each failure, up to 15 minutes
 * (never less than its own interval); one that answers, even with an error, keeps its interval.
 */
export function effectiveInterval(
	row: Pick<
		UptimeCheckRow,
		'intervalMin' | 'state' | 'failures' | 'downAfter' | 'lastStatus' | 'lastMs' | 'timeoutMs'
	>
): number {
	const silent = row.lastStatus === null && (row.lastMs ?? 0) >= row.timeoutMs - 1_000;
	if (row.state !== 'down' || !silent) return row.intervalMin;
	const over = Math.max(0, row.failures - row.downAfter);
	return Math.max(
		row.intervalMin,
		Math.min(row.intervalMin * 2 ** Math.min(over, 10), UPTIME_BACKOFF_MAX_MIN)
	);
}

/** Whether a check is due at `now`: never ran, or its interval passed (a few seconds of slack). */
export const isDue = (
	row: Pick<UptimeCheckRow, 'enabled' | 'targetOn' | 'lastAt'> &
		Parameters<typeof effectiveInterval>[0],
	now: Date
): boolean =>
	row.enabled &&
	row.targetOn &&
	(row.lastAt === null ||
		now.getTime() - Date.parse(row.lastAt) >= effectiveInterval(row) * 60_000 - 5_000 ||
		// last run "in the future": the clock was ahead then. Waiting for that date would stop the
		// check for as long as the clock was wrong by
		Date.parse(row.lastAt) - now.getTime() > effectiveInterval(row) * 60_000);

/**
 * Checks waiting for a worker or running: a pool of workers (uptimePoolSize) takes them in order. The pool outlives
 * the minute task, so a slow target never makes the scheduler skip a minute for the others; a
 * check still queued or running is not queued again.
 */
type Queued = { id: string; prober: Prober; db: Db; now: Date; queuedAt: number };
const waiting: Queued[] = [];
const pending = new Set<string>();
let workers = 0;
let idle: Promise<void> = Promise.resolve();
let wake: (() => void) | null = null;

function pump(): void {
	while (workers < uptimePoolSize(workers + waiting.length) && waiting.length > 0) {
		const q = waiting.shift()!;
		workers++;
		// in a turn of its own: what throws while the row is read (a database that is busy or gone)
		// gives the place back like a check that failed. Thrown here it kept the place for good, and
		// after as many of those as the pool has places no check ran any more (audit 2026-12-23)
		void Promise.resolve()
			.then(() => {
				// read again: the row may have changed while it waited
				const row = getCheck(q.id, q.db);
				const waitedMs = Date.now() - q.queuedAt;
				if (row) noteWait(waitedMs, row.intervalMin, Date.now());
				return row && isDue(row, q.now)
					? runCheck(row, q.prober, q.db, undefined, waitedMs)
					: undefined;
			})
			.catch((err: unknown) => log.warn({ err, check: q.id }, 'uptime check not run'))
			.finally(() => {
				workers--;
				pending.delete(q.id);
				pump();
				if (workers === 0 && waiting.length === 0) {
					wake?.();
					wake = null;
				}
			});
	}
}

/** Resolves once every queued check has run (tests, shutdown). */
export const uptimeSettled = (): Promise<void> => idle;

/**
 * The minute task: queues every due check for the worker pool and returns at once; sums finished
 * hours and removes old samples once an hour. Returns how many checks it queued.
 */
export function runDueChecks(
	prober: Prober = defaultProber,
	db: Db = getDb(),
	now = new Date()
): Promise<number> {
	syncChecks(db);
	const due = listChecks(db).filter((r) => isDue(r, now) && !pending.has(r.id));
	if (due.length > 0 && workers === 0 && waiting.length === 0)
		idle = new Promise((r) => (wake = r));
	for (const r of due) {
		pending.add(r.id);
		waiting.push({ id: r.id, prober, db, now, queuedAt: Date.now() });
	}
	pump();
	watchQueue(db);
	void watchDns(db, now).catch((err: unknown) => log.warn({ err }, 'dns not checked'));
	rollupHours(db, now);
	if (now.getMinutes() === 7)
		void pruneSamples(db, now).catch((err: unknown) => log.warn({ err }, 'uptime prune failed'));
	return Promise.resolve(due.length);
}
