// Work waiting to start, kept in the database so a panel restart does not lose it. A handler is
// registered by name with the schema of its parameters; an entry has a key, and a second entry with
// the same key is the same work (it is not queued twice).
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { jobQueue } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';

type Handler = { schema: z.ZodType; start: (payload: unknown) => void };
const handlers = new Map<string, Handler>();

/** Registers what starts entries of `name`; `start` may throw (the entry is then dropped and logged). */
export function registerQueueHandler<S extends z.ZodType>(
	name: string,
	schema: S,
	start: (payload: z.infer<S>) => void
): void {
	handlers.set(name, { schema, start: start as (payload: unknown) => void });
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

/** Removes the entry under `key` and starts it through its handler; false when none waited. */
export function startQueued(key: string, db: Db = getDb()): boolean {
	const row = db.select().from(jobQueue).where(eq(jobQueue.key, key)).get();
	if (!row) return false;
	db.delete(jobQueue).where(eq(jobQueue.key, key)).run();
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
		return false;
	}
	try {
		handler.start(parsed.data);
	} catch (err) {
		log.error({ err, key }, 'queued work failed to start');
	}
	return true;
}

/** Boot: starts every entry that waited while the panel was down, oldest first. */
export function resumeQueueOnBoot(db: Db = getDb()): number {
	const keys = db
		.select({ key: jobQueue.key })
		.from(jobQueue)
		.orderBy(jobQueue.createdAt)
		.all()
		.map((r) => r.key);
	let started = 0;
	for (const key of keys) if (startQueued(key, db)) started++;
	return started;
}
