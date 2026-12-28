// The record of an app, as a restore writes it and takes it back.
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import type { AppRow } from '#lib/server/apps/apps.js';

export const appRecord = (db: Db) => ({
	table: 'app' as const,
	insert: (row: AppRow) => void db.insert(app).values(row).run(),
	update: (row: AppRow) => void db.update(app).set(row).where(eq(app.id, row.id)).run(),
	remove: (id: string) => void db.delete(app).where(eq(app.id, id)).run()
});
