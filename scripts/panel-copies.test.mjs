// Finding a whole copy of the panel's database (scripts/lib/panel-copies.mjs): which files count,
// which of them are whole, and when the configuration that came with one is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
	keepOf,
	keyProblemOf,
	localCopies,
	needsConfig,
	NEWER_RELEASE,
	OTHER_KEY,
	newestMigration,
	ownServers,
	pickSnapshot,
	problemOf,
	unpackCopy
} from './lib/panel-copies.mjs';
import { seal } from './lib/rekey-core.mjs';

const Database = createRequire(import.meta.url)('better-sqlite3');

function panelDb(file) {
	const db = new Database(file);
	db.exec('create table user (id text); create table setting (key text, value text)');
	db.close();
}

test('lists the copies newest first and tells the whole ones from the damaged', () => {
	const root = mkdtempSync(join(tmpdir(), 'atc-copies-'));
	try {
		const backupDir = join(root, 'backups');
		const dataDir = join(root, 'data');
		for (const d of [backupDir, join(dataDir, 'backup'), join(root, 'etc')])
			mkdirSync(d, { recursive: true });
		panelDb(join(root, 'panel.db'));
		writeFileSync(join(root, 'etc/panel.env'), 'APP_KEY=one\n');
		const at = (file, day) => {
			utimesSync(file, new Date(Date.UTC(2026, 11, day)), new Date(Date.UTC(2026, 11, day)));
			return file;
		};
		const tar = join(backupDir, 'atc-20261201T010203.tar.gz');
		execFileSync('tar', ['-czf', tar, '-C', root, 'panel.db', 'etc']);
		const update = join(backupDir, 'pre-update-x.db');
		writeFileSync(update, 'not a database');
		const nightly = join(dataDir, 'backup/panel.db');
		const other = new Database(nightly);
		other.exec('create table something (x)');
		other.close();
		writeFileSync(join(backupDir, 'notes.txt'), '');
		at(tar, 1);
		at(update, 3);
		at(nightly, 2);

		const copies = localCopies({ backupDir, dataDir });
		assert.deepEqual(
			copies.map((c) => basename(c.path)),
			['pre-update-x.db', 'panel.db', 'atc-20261201T010203.tar.gz']
		);
		const problems = copies.map((c, i) => {
			unpackCopy(c.path, join(root, `work${i}`));
			return problemOf(Database, join(root, `work${i}`, 'panel.db'));
		});
		assert.match(problems[0], /not a database/);
		assert.equal(problems[1], 'not a panel database');
		assert.equal(problems[2], null);

		// the same key: the configuration in place stays; another server's copy brings its own
		const conf = join(root, 'conf');
		mkdirSync(conf);
		assert.equal(needsConfig(join(root, 'work2'), conf), true);
		writeFileSync(join(conf, 'panel.env'), 'APP_KEY=one\nORIGIN=https://new.example.test\n');
		assert.equal(needsConfig(join(root, 'work2'), conf), false);
		writeFileSync(join(conf, 'panel.env'), 'APP_KEY=two\n');
		assert.equal(needsConfig(join(root, 'work2'), conf), true);
		assert.equal(needsConfig(join(root, 'work1'), conf), false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// regression: after an update that changed the schema was rolled back, `--latest` put a copy
// of the newer schema under the older release
test('a copy of a newer release is passed over, and the one before it is taken', () => {
	const root = mkdtempSync(join(tmpdir(), 'atc-copies-'));
	try {
		const release = join(root, 'release');
		mkdirSync(join(release, 'drizzle/meta'), { recursive: true });
		writeFileSync(
			join(release, 'drizzle/meta/_journal.json'),
			JSON.stringify({ entries: [{ when: 1000 }, { when: 2000 }] })
		);
		assert.equal(newestMigration(release), 2000);
		assert.equal(newestMigration(join(root, 'none')), null);
		const copy = (name, migrations) => {
			const file = join(root, name);
			panelDb(file);
			const db = new Database(file);
			db.exec('create table __drizzle_migrations (id integer, hash text, created_at numeric)');
			for (const at of migrations)
				db.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)').run(
					'h',
					at
				);
			db.close();
			return file;
		};
		const newer = copy('newer.db', [1000, 2000, 3000]);
		const same = copy('same.db', [1000, 2000]);
		const older = copy('older.db', [1000]);
		const newest = newestMigration(release);
		assert.equal(problemOf(Database, newer, newest), NEWER_RELEASE);
		assert.equal(problemOf(Database, same, newest), null);
		// an older one is brought up to date when the panel starts
		assert.equal(problemOf(Database, older, newest), null);
		// what `--latest` does: the first whole one, newest first
		const taken = [newer, same, older].find((f) => problemOf(Database, f, newest) === null);
		assert.equal(basename(taken), 'same.db');
		// a caller that does not ask, and a database without the table, are as before
		assert.equal(problemOf(Database, newer), null);
		panelDb(join(root, 'plain.db'));
		assert.equal(problemOf(Database, join(root, 'plain.db'), newest), null);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// regression: a copy of the database alone from before a change of the key passed every check;
// `restore --latest` took it and the panel came back healthy with no secret it could open
test('a copy whose secrets the key at hand does not open is not a copy to restore', () => {
	const root = mkdtempSync(join(tmpdir(), 'atc-copies-key-'));
	try {
		const key = (n) => Buffer.alloc(32, n).toString('base64');
		const conf = join(root, 'conf');
		const work = join(root, 'work');
		mkdirSync(conf);
		mkdirSync(work);
		writeFileSync(join(conf, 'panel.env'), `APP_KEY=${key(2)}\n`);
		panelDb(join(work, 'panel.db'));
		// no secret at all: nothing a key could fail to open
		assert.equal(keyProblemOf(Database, work, conf), null);
		const db = new Database(join(work, 'panel.db'));
		db.prepare('insert into setting values (?, ?)').run(
			'token',
			JSON.stringify(seal('s3cret', key(1)))
		);
		db.close();
		// the database alone is read with the key in place, which is another one
		assert.equal(keyProblemOf(Database, work, conf), OTHER_KEY);
		// an archive brings its own key along and is read with that
		mkdirSync(join(work, 'etc'));
		writeFileSync(join(work, 'etc/panel.env'), `APP_KEY=${key(1)}\n`);
		assert.equal(keyProblemOf(Database, work, conf), null);
		// the key in place is the copy's own
		rmSync(join(work, 'etc'), { recursive: true });
		writeFileSync(join(conf, 'panel.env'), `APP_KEY=${key(1)}\n`);
		assert.equal(keyProblemOf(Database, work, conf), null);
		// no key at all in place
		rmSync(join(conf, 'panel.env'));
		assert.equal(keyProblemOf(Database, work, conf), OTHER_KEY);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// regression: the newest of all gave a server the records and the key of another
test('takes the newest snapshot of this server out of a repository several servers share', () => {
	const all = [
		{ id: 'bbbb1111', at: '2026-12-26T03:00:00Z', host: 'b' },
		{ id: 'aaaa1111', at: '2026-12-25T03:00:00Z', host: 'a' },
		{ id: 'aaaa2222', at: '2026-12-24T03:00:00Z', host: 'a' }
	];
	const pick = (list, id) => pickSnapshot(list, { id, host: 'a' })?.id ?? null;
	assert.equal(pick(all), 'aaaa1111');
	assert.equal(pick(all, 'bbbb1111ffff'), 'bbbb1111');
	assert.equal(pick(all, 'cccc'), null);
	assert.equal(pick([all[0]]), 'bbbb1111');
	assert.equal(pick([]), null);
	assert.throws(
		() => pickSnapshot(all, { host: 'new' }),
		/--snapshot bbbb1111[^]*--snapshot aaaa1111/
	);
});

// regression: two servers of one name in one repository: the newest was taken, of whichever
test('tells two servers of one name apart by their identity', () => {
	const all = [
		{ id: 'bbbb1111', at: '2026-12-26T03:00:00Z', host: 'web', server: 'b'.repeat(16) },
		{ id: 'aaaa1111', at: '2026-12-25T03:00:00Z', host: 'web', server: 'a'.repeat(16) },
		{ id: 'aaaa2222', at: '2026-12-24T03:00:00Z', host: 'web', server: null }
	];
	const pick = (list, servers) => pickSnapshot(list, { host: 'web', servers })?.id ?? null;
	assert.equal(pick(all, ['a'.repeat(16)]), 'aaaa1111');
	assert.throws(() => pick(all, []), /bbbbbbbb.*bbbb1111[^]*aaaaaaaa.*aaaa1111/);
	// one server alone, with backups from before it had an identity
	assert.equal(pick(all.slice(1), []), 'aaaa1111');
	assert.equal(pick([all[2]], ['a'.repeat(16)]), 'aaaa2222');
});

test('knows this server by the record of its panel, on the machine it was made on', () => {
	const root = mkdtempSync(join(tmpdir(), 'atc-own-'));
	try {
		const file = join(root, 'panel.db');
		const machine = createHash('sha256').update('atc-server:here').digest('hex').slice(0, 16);
		const db = new Database(file);
		db.exec('create table setting (key text primary key, value text)');
		db.prepare('insert into setting values (?, ?)').run(
			'server_identity',
			JSON.stringify({ id: 'a1', machine, former: ['b2'] })
		);
		db.close();
		assert.deepEqual(ownServers(Database, file, 'here'), ['a1', 'b2']);
		assert.deepEqual(ownServers(Database, file, 'a copy of it'), []);
		assert.deepEqual(ownServers(Database, join(root, 'none.db'), 'here'), []);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// regression: 0, nothing or a word deleted every archive, the new one too
test('keeps at least one archive', () => {
	assert.equal(keepOf(undefined), 14);
	assert.equal(keepOf('3'), 3);
	for (const bad of ['', '0', '-1', '2.5', 'all', 'NaN']) assert.equal(keepOf(bad), null);
});
