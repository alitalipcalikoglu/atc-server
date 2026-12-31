// Work waiting to start, kept in the database so a panel restart does not lose it. A handler is
// registered by name with the schema of its parameters; an entry has a key, and a second entry with
// the same key is the same work (it is not queued twice).
//
// An entry leaves the table only once the job its handler started has ended (or the handler said it
// is not wanted any more): while the handler runs it is `starting`, while the job runs `running`.
// The same work asked for while it runs marks it `again`: it runs once more when the job ends, so a
// request is never merged into work that read its input before it came. A stop of the panel leaves
// the entry as it was, and the boot starts it again: queued work runs at least once, and work cut
// short runs again (its handler must be safe to repeat, as "deploy the newest commit" is). A handler
// that throws keeps it, to be tried again later, up to a few times; work that has to be done in the
// end is put off in the same way when its job fails (`postponeQueued`).
import { errMessage } from '#lib/shared/error-message.js';
import { and, eq, gt, isNotNull, lte, or } from 'drizzle-orm';
import type { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { isBusy } from '#lib/server/platform/busy.js';
import { needNoUpdate } from '#lib/server/platform/new-work.js';
import { jobQueue } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';

/** `started`: done with; `wait`: keep it until the next try; `gone`: no longer wanted. */
export type QueueOutcome = 'started' | 'wait' | 'gone';
type Handler = {
	schema: z.ZodType;
	start: (payload: unknown) => QueueOutcome | void;
	/** Told when the entry is given up after its last failed start. */
	gaveUp?: (payload: unknown, error: string) => void;
};
const handlers = new Map<string, Handler>();

/** Failed starts before an entry is given up. */
export const QUEUE_MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 30 * 60_000;
/** The rest after a whole round of tries (`postponeQueued`). */
const REST_MS = 60 * 60_000;
/** Wait before the next try after `attempts` failures: 1, 2, 4, 8… minutes, at most 30. */
export const queueBackoffMs = (attempts: number): number =>
	Math.min(MAX_WAIT_MS, 2 ** Math.max(0, attempts - 1) * 60_000);

/** Registers what starts entries of `name`; returning nothing counts as started. */
export function registerQueueHandler<S extends z.ZodType>(
	name: string,
	schema: S,
	start: (payload: z.infer<S>) => QueueOutcome | void,
	gaveUp?: (payload: z.infer<S>, error: string) => void
): void {
	handlers.set(name, { schema, start, gaveUp } as Handler);
}

/**
 * Queues work under `key`; false when the same work is already waiting. Asked for while it runs, it
 * is marked to run once more after.
 */
export function enqueue(key: string, handler: string, payload: unknown, db: Db = getDb()): boolean {
	const added =
		db
			.insert(jobQueue)
			.values({
				key,
				handler,
				payload: JSON.stringify(payload),
				createdAt: new Date().toISOString()
			})
			.onConflictDoNothing()
			.run().changes > 0;
	if (added) return true;
	// (without the mark the same work asked for now would be merged into what already runs)
	if (startedUnmarked.has(key)) markRunning(key, db);
	const again =
		db
			.update(jobQueue)
			.set({ status: 'again' })
			.where(and(eq(jobQueue.key, key), eq(jobQueue.status, 'running')))
			.run().changes > 0;
	// the last request counts, also when an earlier one still waits: it runs with what was asked last
	db.update(jobQueue)
		.set({ handler, payload: JSON.stringify(payload) })
		.where(eq(jobQueue.key, key))
		.run();
	return again;
}

/**
 * The job started for `key` ended: the entry goes, unless the same work was asked for meanwhile or
 * was waiting for this job to end; then it starts now. Returns true when it started again.
 */
export function finishQueued(key: string, db: Db = getDb(), now = new Date()): boolean {
	try {
		const again = finish(key, db, now);
		endedUnmarked.delete(key);
		return again;
	} catch (err) {
		endedUnmarked.add(key);
		log.warn({ err, key }, 'the end of queued work not written down; the minute task does it');
		return false;
	}
}
function finish(key: string, db: Db, now: Date): boolean {
	const row = db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
	if (!row) return false;
	if (row.status === 'running' || startedUnmarked.has(key)) {
		drop(key, db);
		startedUnmarked.delete(key);
		return false;
	}
	if (row.status === 'starting') return false;
	db.update(jobQueue)
		.set({ status: 'waiting', attempts: 0, lastError: null })
		.where(eq(jobQueue.key, key))
		.run();
	return startQueued(key, db, now);
}

/**
 * The job started for `key` ended without doing what it was for: tried again later, each time after
 * a longer wait. Past the last try it rests for an hour and begins anew: what was in the way may be
 * gone by then, and nobody restarts the panel to find out.
 */
export function postponeQueued(
	key: string,
	error: string,
	db: Db = getDb(),
	now = new Date()
): void {
	const row = db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
	if (!row) return;
	const tries = row.attempts + 1;
	const last = tries >= QUEUE_MAX_ATTEMPTS;
	db.update(jobQueue)
		.set({
			status: 'waiting',
			attempts: last ? 0 : tries,
			lastError: error.slice(0, 500),
			nextAt: new Date(now.getTime() + (last ? REST_MS : queueBackoffMs(tries))).toISOString()
		})
		.where(eq(jobQueue.key, key))
		.run();
}
/** How the entry stands; `error`: why it was put off. Null: there is none. */
export function queuedState(
	key: string,
	db: Db = getDb()
): { status: string; error: string | null } | null {
	return (
		db
			.select({ status: jobQueue.status, error: jobQueue.lastError })
			.from(jobQueue)
			.where(eq(jobQueue.key, key))
			.get() ?? null
	);
}
/** Nobody waits for it any more. */
export const dropQueued = (key: string, db: Db = getDb()): void => void drop(key, db);

export const isQueued = (key: string, db: Db = getDb()): boolean =>
	db.select({ key: jobQueue.key }).from(jobQueue).where(eq(jobQueue.key, key)).get() !== undefined;

/**
 * Entries whose work was started and could not be marked so: the database refused the write. Their
 * row says `starting`, where nothing found it again before the next start of the panel.
 */
const startedUnmarked = new Set<string>();
/** Entries whose job ended while the database refused to write that down. */
const endedUnmarked = new Set<string>();

const drop = (key: string, db: Db) => db.delete(jobQueue).where(eq(jobQueue.key, key)).run();

/**
 * Starts the entry under `key` through its handler; true when it started. One whose job runs is left
 * alone: whoever asks may have read the list of what waits a moment ago.
 */
export function startQueued(key: string, db: Db = getDb(), now = new Date()): boolean {
	const row = db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
	if (!row || row.status === 'running' || row.status === 'again' || startedUnmarked.has(key))
		return false;
	const handler = handlers.get(row.handler);
	let payload: unknown = null;
	try {
		payload = JSON.parse(row.payload) as unknown;
	} catch {
		// checked below
	}
	const parsed = handler?.schema.safeParse(payload);
	if (!handler || !parsed?.success) {
		log.warn({ key, handler: row.handler }, 'queued work dropped: no handler or bad parameters');
		// nobody else can say it: what would have told of it is the handler that is missing
		db.transaction(() => {
			drop(key, db);
			notify(
				'schedule.failed',
				{
					severity: 'warning',
					title: say('queue_dropped', { work: key }),
					body: say('queue_dropped_body')
				},
				{ db }
			);
		});
		return false;
	}
	db.update(jobQueue).set({ status: 'starting' }).where(eq(jobQueue.key, key)).run();
	let outcome: QueueOutcome;
	try {
		// (an update may still go back, and would take the record of what begins now along)
		needNoUpdate();
		outcome = handler.start(parsed.data) ?? 'started';
	} catch (err) {
		// a full line says nothing about this work: it is tried again for as long as that lasts
		const attempts = isBusy(err) ? row.attempts : row.attempts + 1;
		const error = errMessage(err);
		if (attempts >= QUEUE_MAX_ATTEMPTS) {
			log.error({ err, key, attempts }, 'queued work given up after failed starts');
			// Both or neither: gone and told by nobody, it would have vanished. Refused, the entry stays
			// as `starting`, and the minute task comes back to it.
			try {
				db.transaction(() => {
					drop(key, db);
					// work nobody else tells of is not to end in the journal alone
					if (handler.gaveUp) handler.gaveUp(parsed.data, error);
					else
						notify(
							'schedule.failed',
							{
								severity: 'warning',
								title: say('queue_given_up', { work: key, tries: attempts }),
								body: error
							},
							{ db }
						);
				});
			} catch (untold) {
				log.warn({ err: untold, key }, 'the end of queued work could not be told; tried again');
			}
		} else {
			log.warn({ err, key, attempts }, 'queued work failed to start; tried again later');
			db.update(jobQueue)
				.set({
					status: 'waiting',
					attempts,
					lastError: error.slice(0, 500),
					nextAt: new Date(now.getTime() + queueBackoffMs(attempts)).toISOString()
				})
				.where(eq(jobQueue.key, key))
				.run();
		}
		return false;
	}
	if (outcome === 'wait') {
		db.update(jobQueue).set({ status: 'waiting' }).where(eq(jobQueue.key, key)).run();
		return false;
	}
	if (outcome === 'gone') {
		drop(key, db);
		return false;
	}
	// kept until the job ends (`finishQueued`): a stop of the panel meanwhile does not lose it
	try {
		markRunning(key, db);
	} catch (err) {
		startedUnmarked.add(key);
		log.warn({ err, key }, 'queued work started, but not marked so; the minute task does it');
	}
	return true;
}
function markRunning(key: string, db: Db): void {
	db.update(jobQueue).set({ status: 'running', nextAt: null }).where(eq(jobQueue.key, key)).run();
	startedUnmarked.delete(key);
}

/**
 * Puts right what a refused write left. A start takes no time of its own (it is not waited for), so
 * whoever looks here and finds `starting` finds a row that nobody is at work on.
 */
function settleUnmarked(db: Db, now: Date): number {
	for (const key of [...endedUnmarked]) finishQueued(key, db, now);
	const stuck = db
		.select({ key: jobQueue.key })
		.from(jobQueue)
		.where(eq(jobQueue.status, 'starting'))
		.all()
		.map((r) => r.key);
	let started = 0;
	for (const key of stuck)
		if (startedUnmarked.has(key)) markRunning(key, db);
		else if (startQueued(key, db, now)) started++;
	return started;
}

/** The minute task: tries again the entries whose failed start waited long enough. */
export function retryQueued(db: Db = getDb(), now = new Date()): number {
	// first: what it puts right may be running, or waiting for longer, by the time the list is read
	let started = settleUnmarked(db, now);
	const keys = db
		.select({ key: jobQueue.key })
		.from(jobQueue)
		.where(
			and(
				isNotNull(jobQueue.nextAt),
				or(
					lte(jobQueue.nextAt, now.toISOString()),
					// further off than any wait: written while the clock was ahead
					gt(jobQueue.nextAt, new Date(now.getTime() + REST_MS + 60_000).toISOString())
				)
			)
		)
		.orderBy(jobQueue.createdAt)
		.all()
		.map((r) => r.key);
	for (const key of keys) if (startQueued(key, db, now)) started++;
	return started;
}

/**
 * Boot: starts every entry that waited, was being started, or whose job ran when the panel stopped
 * (that job ended as interrupted), oldest first.
 */
export function resumeQueueOnBoot(db: Db = getDb(), now = new Date()): number {
	db.update(jobQueue).set({ status: 'waiting' }).run();
	const keys = db
		.select({ key: jobQueue.key })
		.from(jobQueue)
		.orderBy(jobQueue.createdAt)
		.all()
		.map((r) => r.key);
	let started = 0;
	for (const key of keys) if (startQueued(key, db, now)) started++;
	return started;
}
