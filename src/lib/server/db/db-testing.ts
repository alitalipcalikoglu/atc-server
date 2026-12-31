// The database of a unit test: empty, in memory, with the tables of today.
import Database from 'better-sqlite3';
import { createDb, dbOn, runMigrations, type Db } from './index.js';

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
