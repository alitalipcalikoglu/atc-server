// The record of a site, as a restore writes it and takes it back.
import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';

export const siteRecord = (db: Db) => ({
	table: 'site' as const,
	insert: (row: SiteRow) => void db.insert(site).values(row).run(),
	update: (row: SiteRow) => void db.update(site).set(row).where(eq(site.id, row.id)).run(),
	remove: (id: string) => void db.delete(site).where(eq(site.id, id)).run()
});
