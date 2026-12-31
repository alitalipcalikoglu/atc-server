// The database side of the self-update rollback (install/update.sh), on real SQLite files.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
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
	const tmp = tempDir('atc-upd-');
	const prev = release(join(tmp, 'prev'), ['0000_init', '0001_users']);
	const same = release(join(tmp, 'same'), ['0000_init', '0001_users']);
	const next = release(join(tmp, 'next'), ['0000_init', '0001_users', '0002_drop_name']);
	const changed = (a, b) => sh('schema_changed "$1" "$2" && echo yes || echo no', a, b);
	assert.equal(changed(prev, next), 'yes');
	assert.equal(changed(prev, same), 'no');
});

// regression: an automatic rollback switched the code back but left the database on
// the new schema; an incompatible migration left the old release unable to start
test('a rollback after a schema change puts the pre-update database back and keeps the new one', () => {
	const tmp = tempDir('atc-upd-');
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
});

// regression: of the three ways back only the one after a failed deep check of the updater left the
// settings as the release that did not work had written them
test('the settings of before come back, Caddy is restarted only when its own changed', () => {
	const tmp = tempDir('atc-upd-');
	try {
		const conf = join(tmp, 'etc');
		const caddy = join(tmp, 'caddy.service.d/atc.conf');
		mkdirSync(conf);
		mkdirSync(dirname(caddy));
		writeFileSync(join(conf, 'panel.env'), 'PORT=3900\n');
		writeFileSync(caddy, 'old');
		const kept = join(tmp, 'kept');
		sh('settings_keep "$1" "$2" "$3"', conf, caddy, kept);
		writeFileSync(join(conf, 'panel.env'), 'PORT=1\n');
		const back = () => sh('settings_back "$1" "$2" "$3"; echo $CADDY_MOVED', kept, conf, caddy);
		assert.equal(back(), '0');
		assert.equal(readFileSync(join(conf, 'panel.env'), 'utf8'), 'PORT=3900\n');
		writeFileSync(caddy, 'new');
		assert.equal(back(), '1');
		assert.equal(readFileSync(caddy, 'utf8'), 'old');
		// regression: settings that could not be copied back left Caddy with the override of the
		// release that failed as well
		writeFileSync(caddy, 'new');
		const lost = sh(
			'cp() { return 1; }; settings_back "$1" "$2" "$3" || echo lost; echo $CADDY_MOVED',
			kept,
			conf,
			caddy
		);
		assert.equal(lost, 'lost\n1');
		assert.equal(readFileSync(caddy, 'utf8'), 'old');
		// regression: the folder of the record stands in one of the panel's, which could put another
		// under its name; what was in there became the settings of a service of root
		chmodSync(kept, 0o777);
		writeFileSync(caddy, 'new');
		const planted = sh(
			'settings_back "$1" "$2" "$3" || echo refused; echo $CADDY_MOVED',
			kept,
			conf,
			caddy
		);
		assert.equal(planted, 'refused\n0');
		assert.equal(readFileSync(caddy, 'utf8'), 'new');
		chmodSync(kept, 0o700);
		// regression: the message named a copy that was deleted with the record a moment later
		const back2 = `${kept}-there`;
		sh(
			`log() { :; }; date() { echo there; }
eval "$(declare -f settings_lost | sed "s#/var/backups/atc-server/settings#$1#")"; settings_lost "$1"`,
			kept
		);
		assert.equal(readFileSync(join(back2, 'panel.env'), 'utf8'), 'PORT=3900\n');
		// the Caddy override may be what could not be put back
		assert.equal(readFileSync(`${back2}.caddy.conf`, 'utf8'), 'old');
		// regression: on a full disk no copy was made, and the only whole one went with the record
		rmSync(back2, { recursive: true });
		sh(
			`log() { :; }; date() { echo there; }; cp() { [ "$1" = -al ] && command cp "$@"; }
eval "$(declare -f settings_lost | sed "s#/var/backups/atc-server/settings#$1#")"; settings_lost "$1"`,
			kept
		);
		assert.equal(readFileSync(join(back2, 'panel.env'), 'utf8'), 'PORT=3900\n');
		// regression: with no room even for names, the copies went with the record of the update
		rmSync(back2, { recursive: true });
		sh(
			`log() { :; }; date() { echo there; }; cp() { return 1; }
eval "$(declare -f settings_lost | sed "s#/var/backups/atc-server/settings#$1#")"; settings_lost "$1"`,
			kept
		);
		// (beside the data folder, which is the panel's: it could swap what root reads at boot)
		const moved = `${tmp}-settings-kept-there`;
		assert.equal(readFileSync(join(moved, 'panel.env'), 'utf8'), 'PORT=3900\n');
		assert.equal(readFileSync(`${moved}.caddy.conf`, 'utf8'), 'old');
		// (the record that is still open leads to them: the recovery at boot begins from it)
		assert.equal(readFileSync(join(kept, 'conf/panel.env'), 'utf8'), 'PORT=3900\n');
		assert.equal(readFileSync(join(kept, 'caddy.conf'), 'utf8'), 'old');
		rmSync(moved, { recursive: true });
		rmSync(`${moved}.caddy.conf`);
		const roll = readFileSync(join(root, 'install/update.sh'), 'utf8').split('\nroll_back() {')[1];
		assert.match(roll.split('\n}\n')[0], /settings_back "\$KEPT"/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test('only the newest pre-update snapshots are kept', () => {
	const tmp = tempDir('atc-upd-');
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

// regression: a manual switch to an older release kept a database a newer release
// had changed in a way the older one cannot read, and the panel did not start
test('a manual switch reads the schema the older release expects from the database', () => {
	const tmp = tempDir('atc-upd-');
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

// regression: the database in use was moved away before the copy was written; a copy the
// full disk cut short left the panel with no database, which it then made anew, empty
test('a copy that cannot be written leaves the database where it is', () => {
	const tmp = tempDir('atc-upd-');
	try {
		const db = join(tmp, 'panel.db');
		writeFileSync(db, 'live');
		writeFileSync(`${db}-wal`, 'wal');
		const r = sh('db_restore "$1" "$2" S1 && echo restored || echo refused', '/nonexistent/x', db);
		assert.equal(r.split('\n').at(-1), 'refused');
		assert.equal(readFileSync(db, 'utf8'), 'live');
		assert.equal(readFileSync(`${db}-wal`, 'utf8'), 'wal');
		assert.deepEqual(readdirSync(tmp).sort(), ['panel.db', 'panel.db-wal']);
		// and one that can: the copy is in place, what was there is set aside with its files
		writeFileSync(join(tmp, 'snap'), 'before');
		sh('db_restore "$1" "$2" S2', join(tmp, 'snap'), db);
		assert.equal(readFileSync(db, 'utf8'), 'before');
		assert.equal(readFileSync(`${db}.failed-S2`, 'utf8'), 'live');
		assert.equal(existsSync(`${db}-wal`), false);
		assert.equal(existsSync(`${db}.restoring`), false);
		// a second way back: the database set aside by the first one goes, they never piled up
		writeFileSync(join(tmp, 'snap'), 'before again');
		sh('db_restore "$1" "$2" S3', join(tmp, 'snap'), db);
		assert.deepEqual(readdirSync(tmp).sort(), ['panel.db', 'panel.db.failed-S3', 'snap']);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test('of the databases set aside only the newest stays, with its files', () => {
	const tmp = tempDir('atc-upd-');
	try {
		const db = join(tmp, 'panel.db');
		writeFileSync(db, 'live');
		for (const [i, n] of ['A', 'B', 'C'].entries())
			for (const s of ['', '-wal']) {
				writeFileSync(`${db}.failed-${n}${s}`, n);
				execFileSync('touch', ['-d', `2026-12-1${i} 00:00`, `${db}.failed-${n}${s}`]);
			}
		sh('prune_failed_dbs "$1"', db);
		assert.deepEqual(readdirSync(tmp).sort(), [
			'panel.db',
			'panel.db.failed-C',
			'panel.db.failed-C-wal'
		]);
		// nothing set aside: nothing happens
		sh('prune_failed_dbs "$1"', join(tmp, 'other.db'));
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test('an older release is told from a newer one, a prerelease from its release', () => {
	const older = (a, b) => sh('version_older "$1" "$2" && echo yes || echo no', a, b);
	assert.equal(older('1.62.9', '1.62.10'), 'yes');
	assert.equal(older('1.62.10', '1.62.9'), 'no');
	assert.equal(older('1.62.10', '1.62.10'), 'no');
	assert.equal(older('1.63.0-rc.1', '1.63.0'), 'yes');
	assert.equal(older('1.63.0', '1.63.0-rc.1'), 'no');
	assert.equal(older('nonsense', '1.0.0'), 'no');
});

test('the archive that was unpacked must be the release that was asked for, and no older one', () => {
	const text = readFileSync(join(root, 'install/update.sh'), 'utf8');
	const body = text.slice(
		text.indexOf('\ninstall_url() {'),
		text.indexOf('\n# ---- fetch, install, verify')
	);
	// said after the checksum and before anything of the archive is run
	const order = [
		'sha256sum -c',
		'unpack',
		'version_of "$dir"',
		'version_older',
		'install_from "$dir"'
	];
	const at = order.map((word) => body.indexOf(word));
	assert.ok(
		at.every((i) => i >= 0),
		`install_url lacks one of ${order.join(', ')}`
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at
	);
	assert.match(text, /install_url "\$URL" "\$SHA" "\$TARGET_VERSION"/);
});

test('a release says which Node it was built with, and a folder that is gone is not one', () => {
	const tmp = tempDir('atc-upd-');
	try {
		const node = join(tmp, 'runtime/node-v26');
		mkdirSync(join(node, 'bin'), { recursive: true });
		writeFileSync(join(node, 'bin/node'), '#!/bin/sh\n', { mode: 0o755 });
		const rel = join(tmp, 'rel');
		mkdirSync(rel);
		assert.equal(sh('node_of "$1" || echo none', rel), 'none');
		writeFileSync(join(rel, '.node-dir'), `${node}\n`);
		assert.equal(sh('node_of "$1" || echo none', rel), node);
		writeFileSync(join(rel, '.node-dir'), `${tmp}/runtime/gone\n`);
		assert.equal(sh('node_of "$1" || echo none', rel), 'none');
		sh('point_node "$1" "$2"', node, tmp);
		assert.equal(readlinkSync(join(tmp, 'runtime/node')), node);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
