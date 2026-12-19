// The database side of the self-update rollback (install/update.sh), on real SQLite files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const Database = createRequire(import.meta.url)('better-sqlite3');

/** Runs `body` in bash with update.sh's functions loaded. */
const sh = (body, ...args) =>
	execFileSync(
		'bash',
		['-c', `ATC_UPDATE_LIB=1 . "$0"; ${body}`, join(root, 'install/update.sh'), ...args],
		{
			encoding: 'utf8',
			env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` }
		}
	).trim();

function release(dir, tags) {
	mkdirSync(join(dir, 'drizzle/meta'), { recursive: true });
	const entries = tags.map((tag, idx) => ({ idx, tag }));
	writeFileSync(join(dir, 'drizzle/meta/_journal.json'), JSON.stringify({ entries }));
	return dir;
}

test('a release with a new migration counts as a schema change, the same list does not', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'atc-upd-'));
	try {
		const prev = release(join(tmp, 'prev'), ['0000_init', '0001_users']);
		const same = release(join(tmp, 'same'), ['0000_init', '0001_users']);
		const next = release(join(tmp, 'next'), ['0000_init', '0001_users', '0002_drop_name']);
		const changed = (a, b) => sh('schema_changed "$1" "$2" && echo yes || echo no', a, b);
		assert.equal(changed(prev, next), 'yes');
		assert.equal(changed(prev, same), 'no');
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

// regression (user report): an automatic rollback switched the code back but left the database on
// the new schema; an incompatible migration left the old release unable to start
test('a rollback after a schema change puts the pre-update database back and keeps the new one', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'atc-upd-'));
	try {
		const db = join(tmp, 'panel.db');
		const snap = join(tmp, 'pre-update-x.db');
		const live = new Database(db);
		live.pragma('journal_mode = WAL');
		live.exec("CREATE TABLE app (id TEXT, name TEXT); INSERT INTO app VALUES ('a1', 'shop')");
		// the snapshot is taken while the panel holds the database open
		sh('db_snapshot "$1" "$2" "$3"', root, db, snap);
		// the new release's migration drops a column the old release reads
		live.exec('ALTER TABLE app DROP COLUMN name');
		live.close();

		sh('db_restore "$1" "$2" "$3"', snap, db, '20261219T000000Z');
		const back = new Database(db, { readonly: true });
		assert.deepEqual(back.prepare('SELECT id, name FROM app').all(), [{ id: 'a1', name: 'shop' }]);
		back.close();
		const failed = new Database(`${db}.failed-20261219T000000Z`, { readonly: true });
		assert.deepEqual(failed.prepare('SELECT * FROM app').all(), [{ id: 'a1' }]);
		failed.close();
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test('only the newest pre-update snapshots are kept', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'atc-upd-'));
	try {
		for (const [i, n] of ['a', 'b', 'c', 'd', 'e'].entries()) {
			const f = join(tmp, `pre-update-${n}.db`);
			writeFileSync(f, n);
			execFileSync('touch', ['-d', `2026-12-1${i} 00:00`, f]);
		}
		sh('prune_snapshots "$1" 3', tmp);
		const left = ['a', 'b', 'c', 'd', 'e'].filter((n) =>
			existsSync(join(tmp, `pre-update-${n}.db`))
		);
		assert.deepEqual(left, ['c', 'd', 'e']);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

/** A release whose newest drizzle snapshot expects these tables and columns. */
function releaseWithSchema(dir, tables) {
	release(dir, ['0000_init']);
	const snap = {
		tables: Object.fromEntries(
			Object.entries(tables).map(([name, cols]) => [
				name,
				{ name, columns: Object.fromEntries(cols.map((c) => [c, { name: c }])) }
			])
		)
	};
	writeFileSync(join(dir, 'drizzle/meta/0000_snapshot.json'), JSON.stringify(snap));
	return dir;
}

// regression (user report): a manual switch to an older release kept a database a newer release
// had changed in a way the older one cannot read, and the panel did not start
test('a manual switch reads the schema the older release expects from the database', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'atc-upd-'));
	try {
		const db = join(tmp, 'panel.db');
		const live = new Database(db);
		// the newer release added a table and a column, and dropped app.note
		live.exec(
			'CREATE TABLE app (id TEXT, name TEXT, port INTEGER); CREATE TABLE dns_cert (name TEXT)'
		);
		live.close();
		const fits = releaseWithSchema(join(tmp, 'fits'), { app: ['id', 'name'] });
		const old = releaseWithSchema(join(tmp, 'old'), { app: ['id', 'name', 'note'], job: ['id'] });
		assert.equal(sh('schema_missing "$1" "$2"', fits, db), '');
		assert.deepEqual(sh('schema_missing "$1" "$2"', old, db).split('\n'), [
			'column app.note',
			'table job'
		]);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
