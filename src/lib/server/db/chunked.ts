// Deleting many rows at once (a nightly prune after days off, a long history) holds the database
// and the event loop for as long as it takes. One helper deletes in slices and lets other work run
// between them, so a big prune never makes requests wait.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { sql, type SQL } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from './index.js';

/** Rows per slice: small enough to keep each statement short. */
export const DELETE_CHUNK = 2_000;

/** Told of the rows of each slice, in the transaction that deletes them. */
type Going = (ids: number[]) => void;

/** Deletes the rows of `table` that `where` matches, a slice at a time; answers how many went. */
export async function deleteInChunks(
	db: Db,
	table: SQLiteTable,
	where: SQL,
	{ chunk = DELETE_CHUNK, going }: { chunk?: number; going?: Going } = {}
): Promise<number> {
	let total = 0;
	const slice = sql`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${chunk})`;
	for (;;) {
		const gone = going
			? db.transaction(() => {
					const ids = db.all<{ id: number }>(sql`${slice} RETURNING rowid AS id`).map((r) => r.id);
					going(ids);
					return ids.length;
				})
			: db.run(slice).changes;
		total += gone;
		if (gone < chunk) return total;
		await nextTurn();
	}
}

/**
 * The newest id past the newest `max` rows of a table whose ids only grow (`id` AUTOINCREMENT); null
 * while it holds no more than that. The span of the ids says so without counting a row; past it the
 * rows are counted, for rows that went from the middle leave holes in the span.
 */
export function edgeOf(db: Db, table: SQLiteTable, max: number): number | null {
	const span = db.get<{ lo: number | null; hi: number | null }>(
		sql`SELECT min(id) AS lo, max(id) AS hi FROM ${table}`
	);
	if (span?.lo == null || span.hi == null || span.hi - span.lo < max) return null;
	return (
		db.get<{ id: number }>(sql`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1 OFFSET ${max}`)
			?.id ?? null
	);
}

/** Keeps the newest `max` rows of such a table; answers how many went. */
export async function keepNewest(
	db: Db,
	table: SQLiteTable,
	max: number,
	going?: Going
): Promise<number> {
	const edge = edgeOf(db, table, max);
	return edge === null ? 0 : deleteInChunks(db, table, sql`id <= ${edge}`, { going });
}
