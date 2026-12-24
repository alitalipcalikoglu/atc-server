// `npm run backup` on a throwaway configuration folder: the files every backup leaves out stay out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const root = join(import.meta.dirname, '..');

// review: `npm run backup` archived /etc/atc-server whole, registry logins in the clear included
test('npm run backup leaves the registry logins out of the archive', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-backup-test-'));
	try {
		const conf = join(dir, 'conf');
		const out = join(dir, 'out');
		mkdirSync(join(conf, 'docker'), { recursive: true });
		const db = new Database(join(dir, 'panel.db'));
		db.exec('CREATE TABLE t (x)');
		db.close();
		writeFileSync(join(conf, 'panel.env'), `DATABASE_URL=${join(dir, 'panel.db')}\n`);
		writeFileSync(join(conf, 'registry-accounts.json'), '{"secret":"pw"}');
		writeFileSync(join(conf, 'docker/config.json'), '{"auths":{}}');
		execFileSync(process.execPath, [join(root, 'scripts/backup.mjs')], {
			env: { ...process.env, ATC_CONF_DIR: conf, BACKUP_DIR: out },
			stdio: 'pipe'
		});
		const [archive] = readdirSync(out);
		const listed = execFileSync('tar', ['-tzf', join(out, archive)], { encoding: 'utf8' })
			.split('\n')
			.filter(Boolean);
		assert.ok(listed.includes('panel.db'));
		assert.ok(listed.includes('etc/panel.env'));
		assert.ok(!listed.some((f) => f.includes('registry-accounts') || f.startsWith('etc/docker')));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

/** A configuration folder and a database to back up; returns where they are. */
function server(dir) {
	const conf = join(dir, 'conf');
	mkdirSync(join(conf, 'disks/nas'), { recursive: true });
	const db = new Database(join(dir, 'panel.db'));
	db.exec('CREATE TABLE t (x)');
	db.close();
	writeFileSync(join(conf, 'panel.env'), `DATABASE_URL=${join(dir, 'panel.db')}\n`);
	writeFileSync(join(conf, 'disks/nas/credentials'), 'password=pw');
	return conf;
}

// audit 2026-12-23: the files that mount the remote disks (passwords and keys in the clear) were
// in every archive
test('npm run backup leaves the logins of the remote disks out of the archive', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-backup-test-'));
	try {
		const out = join(dir, 'out');
		execFileSync(process.execPath, [join(root, 'scripts/backup.mjs')], {
			env: { ...process.env, ATC_CONF_DIR: server(dir), BACKUP_DIR: out },
			stdio: 'pipe'
		});
		const [archive] = readdirSync(out);
		const listed = execFileSync('tar', ['-tzf', join(out, archive)], { encoding: 'utf8' });
		assert.ok(listed.includes('etc/panel.env'));
		assert.ok(!listed.includes('disks'));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// audit 2026-12-23: the copy of the database and the configuration with the panel's key were
// prepared under the temporary folder of the system
test('npm run backup prepares nothing under the temporary folder and leaves only the archive', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-backup-test-'));
	try {
		const out = join(dir, 'out');
		const tmp = join(dir, 'tmp');
		mkdirSync(tmp);
		mkdirSync(out);
		// what a run that was killed left behind
		mkdirSync(join(out, '.work-old'));
		writeFileSync(join(out, '.work-old/panel.env'), 'APP_KEY=secret');
		writeFileSync(join(out, 'atc-20260101T000000.tar.gz.part'), 'half');
		execFileSync(process.execPath, [join(root, 'scripts/backup.mjs')], {
			env: { ...process.env, ATC_CONF_DIR: server(dir), BACKUP_DIR: out, TMPDIR: tmp },
			stdio: 'pipe'
		});
		// the script says where it works: beside the archive
		const text = readFileSync(join(root, 'scripts/backup.mjs'), 'utf8');
		assert.doesNotMatch(text, /tmpdir\(\)/);
		assert.deepEqual(readdirSync(tmp), []);
		const left = readdirSync(out);
		assert.equal(left.length, 1, left.join(' '));
		assert.match(left[0], /^atc-\d+T\d+\.tar\.gz$/);
		assert.equal(statSync(join(out, left[0])).mode & 0o777, 0o600);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
