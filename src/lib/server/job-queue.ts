// Work waiting to start, kept in the database so a panel restart does not lose it. A handler is
// registered by name with the schema of its parameters; an entry has a key, and a second entry with
// the same key is the same work (it is not queued twice).
//
// An entry leaves the table only once its handler started it (or said it is not wanted any more):
// while the handler runs it is marked `starting`, so a crash in between leaves it to be started at
// the next boot; a handler that throws keeps it, to be tried again later, up to a few times.
import { and, eq, isNotNull, lte } from 'drizzle-orm';
import type { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { jobQueue } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';

/** `started`: done with; `wait`: keep it until the next try; `gone`: no longer wanted. */
export type QueueOutcome = 'started' | 'wait' | 'gone';
type Handler = { schema: z.ZodType; start: (payload: unknown) => QueueOutcome | void };
const handlers = new Map<string, Handler>();

/** Failed starts before an entry is given up. */
export const QUEUE_MAX_ATTEMPTS = 5;
/** Wait before the next try after `attempts` failures: 1, 2, 4, 8… minutes, at most 30. */
export const queueBackoffMs = (attempts: number): number =>
	Math.min(30, 2 ** Math.max(0, attempts - 1)) * 60_000;

/** Registers what starts entries of `name`; returning nothing counts as started. */
export function registerQueueHandler<S extends z.ZodType>(
	name: string,
	schema: S,
	start: (payload: z.infer<S>) => QueueOutcome | void
): void {
	handlers.set(name, { schema, start: start as (payload: unknown) => QueueOutcome | void });
}

/** Queues work under `key`; false when the same key is already waiting. */
export function enqueue(key: string, handler: string, payload: unknown, db: Db = getDb()): boolean {
	return (
		db
			.insert(jobQueue)
			.values({
				key,
				handler,
				payload: JSON.stringify(payload),
				createdAt: new Date().toISOString()
			})
			.onConflictDoNothing()
			.run().changes > 0
	);
}

export const isQueued = (key: string, db: Db = getDb()): boolean =>
	db.select({ key: jobQueue.key }).from(jobQueue).where(eq(jobQueue.key, key)).get() !== undefined;

const drop = (key: string, db: Db) => db.delete(jobQueue).where(eq(jobQueue.key, key)).run();

/** Starts the entry under `key` through its handler; true when it started. */
export function startQueued(key: string, db: Db = getDb(), now = new Date()): boolean {
	const row = db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
	if (!row) return false;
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
		drop(key, db);
		return false;
	}
	db.update(jobQueue).set({ status: 'starting' }).where(eq(jobQueue.key, key)).run();
	let outcome: QueueOutcome;
	try {
		outcome = handler.start(parsed.data) ?? 'started';
	} catch (err) {
		const attempts = row.attempts + 1;
		const error = err instanceof Error ? err.message : String(err);
		if (attempts >= QUEUE_MAX_ATTEMPTS) {
			log.error({ err, key, attempts }, 'queued work given up after failed starts');
			drop(key, db);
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
	drop(key, db);
	return outcome !== 'gone';
}

/** The minute task: tries again the entries whose failed start waited long enough. */
export function retryQueued(db: Db = getDb(), now = new Date()): number {
	const keys = db
		.select({ key: jobQueue.key })
		.from(jobQueue)
		.where(and(isNotNull(jobQueue.nextAt), lte(jobQueue.nextAt, now.toISOString())))
		.orderBy(jobQueue.createdAt)
		.all()
		.map((r) => r.key);
	let started = 0;
	for (const key of keys) if (startQueued(key, db, now)) started++;
	return started;
}

/** Boot: starts every entry that waited (or was being started) while the panel was down, oldest first. */
export function resumeQueueOnBoot(db: Db = getDb(), now = new Date()): number {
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
