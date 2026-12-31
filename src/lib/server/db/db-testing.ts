// The database of a unit test: empty, in memory, with the tables of today.
import Database from 'better-sqlite3';
import { and, desc, eq } from 'drizzle-orm';
import { createDb, dbOn, runMigrations, type Db } from './index.js';
import { deploy, notificationEvent } from './schema.js';

/** A database every migration has run on, made once for each worker: the others are copies of it. */
let migrated: Buffer | undefined;

export function testDb(): Db {
	if (!migrated) {
		const first = createDb(':memory:');
		runMigrations(first);
		migrated = first.$client.serialize();
		first.$client.close();
	}
	return dbOn(new Database(migrated));
}

/** The newest deploys of an app, a site or a stack, whole rows. */
export const listDeploys = (
	targetId: string,
	limit: number,
	db: Db,
	targetKind?: (typeof deploy.$inferSelect)['targetKind']
): (typeof deploy.$inferSelect)[] =>
	db
		.select()
		.from(deploy)
		.where(
			and(eq(deploy.targetId, targetId), targetKind ? eq(deploy.targetKind, targetKind) : undefined)
		)
		.orderBy(desc(deploy.id))
		.limit(limit)
		.all();

/** The newest events, open or not. */
export const recentEvents = (limit: number, db: Db): (typeof notificationEvent.$inferSelect)[] =>
	db.select().from(notificationEvent).orderBy(desc(notificationEvent.firedAt)).limit(limit).all();
