// What scripts/setup.mjs reads from the panel's database before it writes the configuration, apart
// from the questions, so it can be tested against a real one.
import { existsSync } from 'node:fs';
import { countSecrets } from './rekey-core.mjs';

/**
 * Opens the database read-only; null when there is none yet (a first installation) or it cannot be
 * read (a damaged one is the restore's to mend, not the setup's to judge).
 * @param {typeof import('better-sqlite3')} Database
 * @param {string} file
 */
function opened(Database, file) {
	if (!existsSync(file)) return null;
	try {
		const db = new Database(file, { readonly: true, fileMustExist: true });
		db.prepare('select 1 from sqlite_master limit 1').get();
		return db;
	} catch {
		return null;
	}
}

/**
 * The secrets a configuration without a key would lose: a setup that found no APP_KEY wrote a new
 * one, the panel started healthy, and nothing stored could be opened any more (audit 2026-12-23).
 * @param {typeof import('better-sqlite3')} Database
 * @param {string} file
 * @returns {number}
 */
export function secretsWithoutKey(Database, file) {
	const db = opened(Database, file);
	if (!db) return 0;
	try {
		return countSecrets(db);
	} catch {
		return 0;
	} finally {
		db.close();
	}
}

/**
 * The backup time saved on the Backups page, which the answer of the setup never changes; null
 * when no plan was saved yet.
 * @param {typeof import('better-sqlite3')} Database
 * @param {string} file
 * @returns {string | null}
 */
export function savedBackupCron(Database, file) {
	const db = opened(Database, file);
	if (!db) return null;
	try {
		const row = /** @type {{ value: string } | undefined} */ (
			db.prepare("select value from setting where key = 'backup_plan'").get()
		);
		const cron = row ? JSON.parse(row.value)?.cron : null;
		return typeof cron === 'string' && cron ? cron : null;
	} catch {
		return null;
	} finally {
		db.close();
	}
}
