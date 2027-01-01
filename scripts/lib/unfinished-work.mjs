// What a copy of the panel's database holds of work that was under way when it was made. The next
// start of the panel finishes such work or takes it back; after a restore that work is long over,
// and finishing it again took away what the server had made since: a database set up by a restore
// that had ended well was removed with its volume.

/** Settings that name work of that moment (their meaning: src/lib/server/settings.ts). */
export const UNFINISHED_SETTINGS = [
	'restore_journal',
	'container_swaps',
	'container_leftovers',
	'backup_paused',
	'backup_started',
	'site_leftovers',
	'persist_restart',
	'persist_moves',
	'wordpress_installs',
	'mail_dns_undo',
	'retention_pending',
	'vpn_reapply'
];
/** Tables whose every row is work that waits or runs. */
export const UNFINISHED_TABLES = ['job_queue', 'deploy_recovery'];

/**
 * Takes it out of an unpacked copy, in the file itself; returns the names of what was there.
 * @param {typeof import('better-sqlite3')} Database
 * @param {string} file
 * @returns {string[]}
 */
export function dropUnfinishedWork(Database, file) {
	const db = new Database(file, { fileMustExist: true });
	try {
		const has = db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").pluck();
		/** @type {string[]} */
		const found = [];
		/** @param {string} name @param {string} sql @param {string[]} values */
		const run = (name, sql, ...values) => {
			if (db.prepare(sql).run(...values).changes > 0) found.push(name);
		};
		db.transaction(() => {
			if (has.get('setting'))
				for (const key of UNFINISHED_SETTINGS) run(key, 'delete from setting where key = ?', key);
			for (const table of UNFINISHED_TABLES) if (has.get(table)) run(table, `delete from ${table}`);
			// the way back of an update of a store app: taken, it put the old version over newer data
			// (the copy is as old as it is: the table is older than its column)
			const column = 'select 1 from pragma_table_info(?) where name = ?';
			if (db.prepare(column).get('store_install', 'pending_update'))
				run(
					'store_install',
					'update store_install set pending_update = null where pending_update is not null'
				);
			if (has.get('deploy'))
				run('deploy', "update deploy set status = 'failed' where status = 'running'");
			// the dump may have ended well since: with no record its file is looked at at the start
			if (has.get('db_dump')) run('db_dump', "delete from db_dump where status = 'running'");
		})();
		// the copy is taken as one file
		db.pragma('wal_checkpoint(TRUNCATE)');
		return found;
	} finally {
		db.close();
	}
}
