// The database of a unit test: empty, in memory, with the tables of today.
import { createDb, runMigrations, type Db } from './index.js';

export function testDb(): Db {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}
