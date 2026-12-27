// restore-check: a real restore on a throw-away machine (CI), never on a server in use. A marker is
// written to the panel's database, a backup taken, the marker changed and a row it names deleted;
// then the backup is restored for real (the panel stops and starts again) and the panel must come
// back healthy with the marker and the row as they were at backup time.
//   sudo env ATC_RESTORE_CHECK=1 node scripts/restore-check.mjs
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { readEnv } from './lib/env.mjs';

// It comes with every release and writes to the panel's database and restores over it without a
// question: it runs only where somebody said that this machine is one to try it on.
if (process.env.ATC_RESTORE_CHECK !== '1') {
	console.error(
		'restore-check bir deneme makinesi içindir: veritabanına yazar ve üzerine geri yükleme yapar. Çalışan bir sunucuda kullanmayın (deneme makinesinde: ATC_RESTORE_CHECK=1).'
	);
	process.exit(1);
}

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const panel = readEnv('panel');
const DB_PATH = panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
const BASE = `http://${panel.HOST ?? '127.0.0.1'}:${panel.PORT ?? '3900'}`;
const BACKUPS = '/var/backups/atc-server';
const node = process.execPath;

const fail = (msg) => {
	console.error(`RESTORE CHECK: failed: ${msg}`);
	process.exit(1);
};
const now = () => new Date().toISOString();
const open = () => new Database(DB_PATH, { timeout: 10_000 });

async function healthy(seconds) {
	for (let i = 0; i < seconds; i++) {
		try {
			const res = await fetch(`${BASE}/api/health`);
			if (res.ok) return true;
		} catch {
			// starting
		}
		await sleep(1000);
	}
	return false;
}

// 1. state at backup time
const marker = randomUUID();
const extra = `restore-check-${marker.slice(0, 8)}`;
let db = open();
db.prepare(
	`insert into setting (key, value, updated_at) values ('restore_check', ?, ?)
	 on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`
).run(JSON.stringify(marker), now());
db.prepare(`insert into setting (key, value, updated_at) values (?, '1', ?)`).run(extra, now());
const tablesBefore = db
	.prepare(`select count(*) from sqlite_master where type='table'`)
	.pluck()
	.get();
db.close();

// 2. backup, then change what it holds
execFileSync(node, ['scripts/backup.mjs'], { stdio: 'inherit' });
const archive = readdirSync(BACKUPS)
	.filter((f) => /^atc-.*\.tar\.gz$/.test(f))
	.map((f) => `${BACKUPS}/${f}`)
	.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!archive) fail('no archive was written');
db = open();
db.prepare(`update setting set value = ? where key = 'restore_check'`).run(
	JSON.stringify('changed')
);
db.prepare(`delete from setting where key = ?`).run(extra);
db.close();

// 3. a real restore: the panel stops, the files are replaced, the panel starts again
execFileSync(node, ['scripts/restore.mjs', archive], { stdio: 'inherit' });
if (!(await healthy(90))) fail('the panel did not answer /api/health after the restore');
const active = execFileSync('systemctl', ['is-active', 'atc-panel']).toString().trim();
if (active !== 'active') fail(`atc-panel is ${active}`);

// 4. the data is the backup's again
db = open();
const got = db.prepare(`select value from setting where key = 'restore_check'`).pluck().get();
const back = db.prepare(`select count(*) from setting where key = ?`).pluck().get(extra);
const tablesAfter = db
	.prepare(`select count(*) from sqlite_master where type='table'`)
	.pluck()
	.get();
const check = db.prepare('PRAGMA integrity_check').pluck().get();
db.prepare(`delete from setting where key in ('restore_check', ?)`).run(extra);
db.close();
if (got !== JSON.stringify(marker)) fail(`marker is ${got}, expected the backup's`);
if (back !== 1) fail('a row deleted after the backup did not come back');
if (tablesAfter !== tablesBefore) fail(`${tablesAfter} tables, ${tablesBefore} before`);
if (check !== 'ok') fail(`integrity_check: ${check}`);
// the restarted panel serves pages from the restored database
const login = await fetch(`${BASE}/login`, { redirect: 'manual' });
if (login.status >= 500) fail(`/login answered ${login.status}`);

// 5. the panel's database is destroyed: the panel cannot start, and `--latest` brings it back
execFileSync(node, ['scripts/backup.mjs'], { stdio: 'inherit' });
execFileSync('systemctl', ['stop', 'atc-panel']);
for (const s of ['-wal', '-shm']) rmSync(DB_PATH + s, { force: true });
writeFileSync(DB_PATH, randomBytes(64 * 1024));
execFileSync(node, ['scripts/restore.mjs', '--latest'], { stdio: 'inherit' });
if (!(await healthy(90))) fail('the panel did not answer after a damaged database was replaced');
db = open();
const whole = db.pragma('integrity_check', { simple: true });
const users = db.prepare('select count(*) from user').pluck().get();
db.close();
if (whole !== 'ok') fail(`integrity_check after the damage: ${whole}`);
console.log(`RESTORE CHECK: ok (${archive}; a damaged database was replaced, ${users} users)`);
