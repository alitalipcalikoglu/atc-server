// Finding a whole copy of the panel's database (scripts/lib/panel-copies.mjs): which files count,
// which of them are whole, and when the configuration that came with one is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { localCopies, needsConfig, problemOf, unpackCopy } from './lib/panel-copies.mjs';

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
