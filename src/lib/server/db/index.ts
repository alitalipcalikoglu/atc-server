import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import Database from 'better-sqlite3';
import * as schema from './schema.js';
import { config } from '../config.js';
import { log } from '../log.js';
import { foldText } from '../../fold.js';
import { growLog, makeRoomToOpen } from './reserve.js';

export type Db = ReturnType<typeof createDb>;
/** The database or a transaction on it: what a function takes that others call inside theirs. */
export type DbOrTx = BaseSQLiteDatabase<'sync', Database.RunResult, typeof schema>;

/** Open a database with WAL and foreign keys enabled. `:memory:` is supported for tests. */
export function createDb(url: string) {
	if (url !== ':memory:') mkdirSync(dirname(url), { recursive: true });
	makeRoomToOpen(url);
	return dbOn(new Database(url));
}

/** The same over a connection that is open already (a test's copy of a migrated database). */
export function dbOn(client: Database.Database) {
	client.pragma('journal_mode = WAL');
	// safe with WAL: the file stays consistent. FULL waits for the disk on every write, which stops the
	// whole panel for seconds while a backup or a copy keeps the disk busy.
	client.pragma('synchronous = NORMAL');
	client.pragma('foreign_keys = ON');
	// the search's own folding in SQL: a match is found by SQLite whatever letters it has, and the
	// limit counts matches, not the first rows of the alphabet
	client.function('atc_fold', { deterministic: true }, (text: unknown) =>
		typeof text === 'string' ? foldText(text) : text
	);
	const db = drizzle(client, { schema });
	// The write lock is taken at the start. A transaction that reads first and writes later is refused
	// at once, without waiting, when another connection (the threads of reserve.ts and care.ts) wrote
	// in between: "database is locked" ended scheduled work.
	const transaction = db.transaction.bind(db);
	db.transaction = (work, options) => transaction(work, { behavior: 'immediate', ...options });
	return db;
}

export const MIGRATIONS_FOLDER = './drizzle';

/**
 * SQLite changes a column by making the table anew and dropping the old one, and a drop deletes the
 * rows that point at it. The migration switches that off itself, but a `pragma foreign_keys` inside a
 * transaction does nothing, and all of them run in one: it is switched off here, around it.
 */
export function runMigrations(target: Db, folder = MIGRATIONS_FOLDER): void {
	const client = target.$client;
	// the table and the order are those of drizzle's own `migrate`, which has no room for a look at the
	// outcome before it is kept
	client.exec(
		'CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)'
	);
	const last = Number(
		client.prepare('SELECT max(created_at) FROM __drizzle_migrations').pluck().get() ?? -1
	);
	const due = readMigrationFiles({ migrationsFolder: folder }).filter((x) => x.folderMillis > last);
	if (due.length === 0) return;
	const note = client.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)');
	client.pragma('foreign_keys = OFF');
	try {
		client.transaction(() => {
			const before = orphans(client);
			for (const { sql, hash, folderMillis } of due) {
				for (const statement of sql) client.exec(statement);
				note.run(hash, folderMillis);
			}
			// Rows that lost the row they belong to end the migration and nothing of it stays: the update
			// goes back to the release before, whose data is whole. What was so already is not its doing.
			const lost = [...orphans(client)].filter(([key, o]) => o.rows > (before.get(key)?.rows ?? 0));
			if (lost.length > 0)
				throw new Error(
					`the migration was taken back: rows without the row they belong to in ${[...new Set(lost.map(([, o]) => o.table))].join(', ')}`
				);
		})();
	} finally {
		client.pragma('foreign_keys = ON');
	}
}
/**
 * The rows that point at a row that is not there, by what they look for: a table made anew gives its
 * rows new numbers, and a count for each table would hide a new one behind an old one that went.
 */
function orphans(client: Db['$client']): Map<string, { table: string; rows: number }> {
	const found = new Map<string, { table: string; rows: number }>();
	const readers = new Map<string, (rowid: number) => unknown>();
	const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
	for (const { table, rowid, parent, fkid } of client.pragma('foreign_key_check') as {
		table: string;
		rowid: number | null;
		parent: string;
		fkid: number;
	}[]) {
		const link = `${table} ${parent} ${fkid}`;
		let read = readers.get(link);
		if (!read) {
			const columns = (
				client.pragma(`foreign_key_list(${quoted(table)})`) as { id: number; from: string }[]
			).filter((c) => c.id === fkid);
			const row = client
				.prepare(
					`SELECT ${columns.map((c) => quoted(c.from)).join(', ')} FROM ${quoted(table)} WHERE rowid = ?`
				)
				.raw();
			read = (id) => row.get(id);
			readers.set(link, read);
		}
		const key = `${table} ${parent} ${JSON.stringify(rowid === null ? null : read(rowid))}`;
		const seen = found.get(key);
		if (seen) seen.rows++;
		else found.set(key, { table, rows: 1 });
	}
	return found;
}

let instance: Db | undefined;
/** Lazily opened so that importing server modules (build analysis, tests) never touches the disk. */
export function getDb(): Db {
	instance ??= createDb(config.DATABASE_URL);
	return instance;
}

let migrated = false;
/** Idempotent: migrates once per process and logs once. */
export function migrateOnBoot(): void {
	if (migrated) return;
	// first: a full disk has nothing left for a migration once others wrote
	try {
		growLog(getDb());
	} catch (err) {
		log.warn({ err }, 'the write-ahead log could not be made ready');
	}
	runMigrations(getDb());
	migrated = true;
	log.info({ database: config.DATABASE_URL }, 'database migrated');
}

export function isMigrated(): boolean {
	return migrated;
}

export function dbHealthy(): boolean {
	try {
		getDb().$client.prepare('select 1').get();
		return true;
	} catch {
		return false;
	}
}
