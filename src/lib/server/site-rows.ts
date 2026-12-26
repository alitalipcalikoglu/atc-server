// The stored sites, for whoever only reads them: sites.ts writes them and asks for certificates,
// and what it asks reads the sites too.
import { asc } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';

export type SiteRow = typeof site.$inferSelect;

export function parseDomains(row: Pick<SiteRow, 'domains'>): string[] {
	return z.array(z.string()).parse(JSON.parse(row.domains));
}

export function listSites(db: DbOrTx = getDb()): SiteRow[] {
	return db.select().from(site).orderBy(asc(site.name)).all();
}
