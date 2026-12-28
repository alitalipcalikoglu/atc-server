import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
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
	const client = new Database(url);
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
	const done = (): number => {
		try {
			return Number(client.prepare('select count(*) from __drizzle_migrations').pluck().get());
		} catch {
			return 0; // the first start: no such table yet
		}
	};
	const before = done();
	client.pragma('foreign_keys = OFF');
	try {
		migrate(target, { migrationsFolder: folder });
	} finally {
		client.pragma('foreign_keys = ON');
	}
	if (done() === before) return;
	const lost = client.pragma('foreign_key_check') as { table: string }[];
	if (lost.length > 0)
		log.error(
			{ tables: [...new Set(lost.map((r) => r.table))], rows: lost.length },
			'rows without the row they belong to after the migration'
		);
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
