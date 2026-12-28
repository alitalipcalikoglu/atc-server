// The record of a database, as a restore writes it and takes it back.
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';

export const databaseRecord = (db: Db) => ({
	table: 'database' as const,
	insert: (row: DatabaseRow) => void db.insert(database).values(row).run(),
	update: (row: DatabaseRow) =>
		void db.update(database).set(row).where(eq(database.id, row.id)).run(),
	remove: (id: string) => void db.delete(database).where(eq(database.id, id)).run()
});
