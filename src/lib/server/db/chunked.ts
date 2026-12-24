// Deleting many rows at once (a nightly prune after days off, a long history) holds the database
// and the event loop for as long as it takes. One helper deletes in slices and lets other work run
// between them, so a big prune never makes requests wait.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { sql, type SQL } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from './index.js';

/** Rows per slice: small enough to keep each statement short. */
export const DELETE_CHUNK = 2_000;

/** Deletes the rows of `table` that `where` matches, a slice at a time; answers how many went. */
export async function deleteInChunks(
	db: Db,
	table: SQLiteTable,
	where: SQL,
	chunk: number = DELETE_CHUNK
): Promise<number> {
	let total = 0;
	for (;;) {
		const gone = db.run(
			sql`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${chunk})`
		).changes;
		total += gone;
		if (gone < chunk) return total;
		await nextTurn();
	}
}

/**
 * Keeps the newest `max` rows of a table whose ids only grow (`id` AUTOINCREMENT) and whose rows go
 * from the old end only; answers how many went. It asks for the span of the ids and counts no row,
 * so it costs nothing while the table is within its bound.
 */
export async function keepNewest(db: Db, table: SQLiteTable, max: number): Promise<number> {
	const span = db.get<{ lo: number | null; hi: number | null }>(
		sql`SELECT min(id) AS lo, max(id) AS hi FROM ${table}`
	);
	if (span?.lo == null || span.hi == null || span.hi - span.lo < max) return 0;
	return deleteInChunks(db, table, sql`id <= ${span.hi - max}`);
}
