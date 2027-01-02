// Going back to an older release by hand (install/update.sh --switch), run from its first line to its
// last on a temp root: the services and the panel's answer are stand-ins, the databases are real.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const Database = createRequire(import.meta.url)('better-sqlite3');
const columns = (db, table) =>
	db
		.prepare(`PRAGMA table_info(${table})`)
		.all()
		.map((c) => c.name);

/** 1.0.0 reads `app.note`; the migration of 1.1.0 drops it. 1.1.0 runs, and has migrated. */
function server() {
	const r = tempDir('atc-switch-');
	const at = (p) => join(r, p);
	for (const d of [
		'run/lock',
		'run/atc-server',
		'etc/atc-server',
		'etc/systemd/system/caddy.service.d',
		'var/lib/atc-server',
		'var/backups/atc-server',
		'opt/atc-server/bin',
		'opt/atc-server/runtime/node/bin',
		'bin'
	])
		mkdirSync(at(d), { recursive: true });
	writeFileSync(
		at('etc/atc-server/panel.env'),
		`ATC_LANG=en\nPORT=3900\nDATABASE_URL=${at('var/lib/atc-server/panel.db')}\n`
	);
	for (const [version, tags, cols] of [
		['1.0.0', ['0000_init'], ['id', 'note']],
		['1.1.0', ['0000_init', '0001_drop_note'], ['id']]
	]) {
		const dir = at(`opt/atc-server/releases/${version}`);
		for (const d of ['server', 'install', 'scripts', 'drizzle/meta'])
			mkdirSync(join(dir, d), { recursive: true });
		symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
		writeFileSync(join(dir, 'scripts/setup.mjs'), '');
		for (const u of ['atc-agent', 'atc-panel'])
			writeFileSync(join(dir, `install/${u}.service`), `${u} of ${version}\n`);
		const entries = tags.map((tag, idx) => ({ idx, tag, when: 1000 * (idx + 1) }));
		writeFileSync(join(dir, 'drizzle/meta/_journal.json'), JSON.stringify({ entries }));
		const app = { name: 'app', columns: Object.fromEntries(cols.map((c) => [c, { name: c }])) };
		writeFileSync(
			join(dir, `drizzle/meta/000${tags.length - 1}_snapshot.json`),
			JSON.stringify({ tables: { app } })
		);
	}
	symlinkSync(at('opt/atc-server/releases/1.1.0'), at('opt/atc-server/current'));
	// a panel that starts applies the migrations of its release, as the real one does
	writeFileSync(
		at('bin/boot.cjs'),
		`const fs = require('node:fs');
		const Database = require(${JSON.stringify(join(root, 'node_modules/better-sqlite3'))});
		const db = new Database(${JSON.stringify(at('var/lib/atc-server/panel.db'))});
		const { entries } = JSON.parse(fs.readFileSync(${JSON.stringify(at('opt/atc-server/current/drizzle/meta/_journal.json'))}, 'utf8'));
		const done = db.prepare('SELECT max(created_at) FROM __drizzle_migrations').pluck().get();
		for (const e of entries.filter((e) => e.when > done)) {
			db.exec('ALTER TABLE app DROP COLUMN note');
			db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run(e.tag, e.when);
		}`
	);
	const script = (name, text) => {
		writeFileSync(at(`bin/${name}`), `#!/bin/bash\n${text}\n`);
		chmodSync(at(`bin/${name}`), 0o755);
	};
	script(
		'systemctl',
		`echo "$*" >> "${at('calls')}"
case "$*" in restart*atc-panel*) python3 -I -c 'import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute("select count(*) from setting").fetchone()[0])' "${at('var/lib/atc-server/panel.db')}" > "${at('settings')}" 2>/dev/null ;; esac
case "$*" in start*atc-panel*|restart*atc-panel*) "${process.execPath}" "${at('bin/boot.cjs')}" ;; esac`
	);
	script(
		'curl',
		`case "$*" in
*http_code*) printf 200 ;;
*) v="$(cat "${at('opt/atc-server/current/package.json')}")"; case "$v" in *"$(cat "${at('broken')}" 2>/dev/null || echo none)"*) exit 1 ;; esac
   printf '{"ok":true,%s' "\${v#\\{}" ;;
esac`
	);
	const db = new Database(at('var/lib/atc-server/panel.db'));
	db.exec(`CREATE TABLE app (id TEXT, note TEXT);
		INSERT INTO app VALUES ('before the update', 'x');
		CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);
		INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('0000_init', 1000);`);
	db.exec(`VACUUM INTO '${at('var/backups/atc-server/pre-update-x.db')}'`);
	db.exec(`ALTER TABLE app DROP COLUMN note;
		INSERT INTO app VALUES ('after the update');
		INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('0001_drop_note', 2000);`);
	db.close();
	// the script with its folders under the temp root, and no wait between two looks at the panel
	const moved = (file) =>
		readFileSync(join(root, file), 'utf8')
			.replace(/(?<![\w/}.])\/(opt|etc|var|run)\//g, `${r}/$1/`)
			.replaceAll('sleep 2\n', 'sleep 0.01\n');
	mkdirSync(at('opt/atc-server/current/install'), { recursive: true });
	writeFileSync(at('opt/atc-server/current/install/update.sh'), moved('install/update.sh'));
	writeFileSync(
		at('opt/atc-server/bin/atc-update-recover'),
		readFileSync(join(root, 'install/update-txn.sh'), 'utf8')
	);
	const run = (command) =>
		spawnSync('bash', ['-c', command], {
			encoding: 'utf8',
			env: {
				...process.env,
				PATH: `${at('bin')}:${dirname(process.execPath)}:${process.env.PATH}`,
				ATC_LANG: 'en',
				ATC_ROOT: r,
				ATC_SYSTEMCTL: at('bin/systemctl')
			}
		});
	return {
		r,
		at,
		run,
		current: () => readlinkSync(at('opt/atc-server/current')).split('/').at(-1),
		log: (id) => readFileSync(at(`var/log/atc-server/update-${id}.log`), 'utf8'),
		state: (id) => JSON.parse(readFileSync(at(`run/atc-server/update-${id}.json`), 'utf8')),
		db: () => new Database(at('var/lib/atc-server/panel.db'), { readonly: true })
	};
}
const SWITCH = (s, id = 'hand', to = '1.0.0') =>
	`bash ${s.at('opt/atc-server/releases/1.1.0/install/update.sh')} --id ${id} --switch ${s.at(`opt/atc-server/releases/${to}`)}`;

// regression: the documented way was to restore the copy and to switch after it. The release in use
// started in between and changed the copy the same way again: the switch was refused for ever, and
// what the panel had recorded since the update was gone
test('a release that cannot read the database is gone back to with the command the refusal names', () => {
	const s = server();
	assert.equal(s.run(SWITCH(s)).status, 1);
	assert.equal(s.current(), '1.1.0');
	const said = s.state('hand').error;
	assert.match(s.log('hand'), /column app\.note/);
	const command = /sudo (bash \S+ --id hand --switch \S+ --database \S+)$/.exec(said)?.[1];
	assert.ok(command, said);
	const res = s.run(command);
	assert.equal(res.status, 0, s.log('hand'));
	assert.equal(s.state('hand').status, 'done');
	assert.equal(s.current(), '1.0.0');
	const db = s.db();
	assert.deepEqual(columns(db, 'app'), ['id', 'note']);
	assert.deepEqual(db.prepare('SELECT id FROM app').pluck().all(), ['before the update']);
	db.close();
	// the database that was left is kept whole, for who wants to look something up
	const kept = readdirSync(s.at('var/backups/atc-server')).find((f) => f.includes('hand-1.0.0'));
	const old = new Database(s.at(`var/backups/atc-server/${kept}`), { readonly: true });
	assert.ok(old.prepare('SELECT id FROM app').pluck().all().includes('after the update'));
	old.close();
	// stopped before the copy, started after the release had moved; nothing is left open
	const calls = readFileSync(s.at('calls'), 'utf8').split('\n');
	assert.ok(calls.indexOf('stop atc-panel') < calls.indexOf('restart atc-agent atc-panel'));
	assert.ok(!existsSync(s.at('var/lib/atc-server/.update')));
});

test('a release that does not start with the copy is left, and its database with it', () => {
	const s = server();
	writeFileSync(s.at('broken'), '1.0.0');
	const copy = s.at('var/backups/atc-server/pre-update-x.db');
	assert.equal(s.run(`${SWITCH(s)} --database ${copy}`).status, 1);
	assert.equal(s.state('hand').status, 'rolled_back', s.log('hand'));
	assert.equal(s.current(), '1.1.0');
	const db = s.db();
	assert.deepEqual(db.prepare('SELECT id FROM app').pluck().all(), [
		'before the update',
		'after the update'
	]);
	db.close();
	assert.ok(!existsSync(s.at('var/lib/atc-server/.update')));
});

// regression: a switch to a newer release took no copy. Its migration changed the database before the
// release failed, and the release it went back to could not read it any more: neither ran
test('a newer release that does not start leaves the database as it was before it', () => {
	const s = server();
	const copy = s.at('var/backups/atc-server/pre-update-x.db');
	assert.equal(s.run(`${SWITCH(s)} --database ${copy}`).status, 0, s.log('hand'));
	writeFileSync(s.at('broken'), '1.1.0');
	assert.equal(s.run(SWITCH(s, 'up', '1.1.0')).status, 1);
	assert.equal(s.state('up').status, 'rolled_back', s.log('up'));
	assert.equal(s.current(), '1.0.0');
	const db = s.db();
	assert.deepEqual(columns(db, 'app'), ['id', 'note']);
	assert.equal(db.prepare('SELECT note FROM app').pluck().get(), 'x');
	db.close();
	assert.ok(!existsSync(s.at('var/lib/atc-server/.update')));
});

test('a newer release that starts keeps the copy of the database from before it', () => {
	const s = server();
	const copy = s.at('var/backups/atc-server/pre-update-x.db');
	assert.equal(s.run(`${SWITCH(s)} --database ${copy}`).status, 0, s.log('hand'));
	assert.equal(s.run(SWITCH(s, 'up', '1.1.0')).status, 0, s.log('up'));
	const db = s.db();
	assert.deepEqual(columns(db, 'app'), ['id']);
	db.close();
	const kept = readdirSync(s.at('var/backups/atc-server')).find((f) => f.includes('up-1.1.0'));
	assert.ok(kept);
	const old = new Database(s.at(`var/backups/atc-server/${kept}`), { readonly: true });
	assert.deepEqual(columns(old, 'app'), ['id', 'note']);
	old.close();
});

test('a copy that is missing, damaged or too new changes nothing', () => {
	const s = server();
	writeFileSync(s.at('half.db'), 'half a file');
	s.run(
		`cp ${s.at('var/lib/atc-server/panel.db')} ${s.at('var/backups/atc-server/pre-update-y.db')}`
	);
	for (const [copy, why] of [
		[s.at('none.db'), /not found/],
		[s.at('var/lib/atc-server/panel.db'), /not found/],
		[s.at('half.db'), /damaged, or too new/],
		[s.at('var/backups/atc-server/pre-update-y.db'), /damaged, or too new/]
	]) {
		assert.equal(s.run(`${SWITCH(s)} --database ${copy}`).status, 1);
		assert.match(s.state('hand').error, why, copy);
		assert.equal(s.current(), '1.1.0');
	}
	assert.ok(!existsSync(s.at('calls')), 'a service was touched');
	// of two copies the one the release reads is named, though the other is newer
	s.run(SWITCH(s));
	assert.match(s.state('hand').error, /pre-update-x\.db$/);
});

// regression: the rules of the newer release stayed with nobody to keep them, and the older one found
// no DNS account
test('an older release is left no rules it cannot keep, and its DNS account where it looks for it', () => {
	const s = server();
	const copy = s.at('var/backups/atc-server/pre-update-x.db');
	assert.equal(s.run(`${SWITCH(s)} --database ${copy}`).status, 0, s.log('hand'));
	const db = new Database(s.at('var/lib/atc-server/panel.db'));
	db.exec(`CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
		CREATE TABLE dns_account (id TEXT, kind TEXT, token_enc TEXT, zones TEXT, checked_at TEXT, created_at TEXT);
		INSERT INTO dns_account VALUES ('b', 'hetzner', 'two', '[]', 'x', '2027-02'), ('a', 'cloudflare', 'one', '["a.test"]', 'y', '2027-01');`);
	db.close();
	const walls = s.at('var/lib/atc-walls');
	mkdirSync(walls);
	const uninstall = s.at('opt/atc-server/releases/1.0.0/install/uninstall.sh');
	writeFileSync(uninstall, 'nft delete table inet atc_walls\n');
	// one that knows the rules keeps them
	assert.equal(s.run(SWITCH(s, 'same')).status, 0, s.log('same'));
	assert.ok(existsSync(walls));
	writeFileSync(uninstall, '');
	assert.equal(s.run(SWITCH(s, 'older')).status, 0, s.log('older'));
	assert.ok(!existsSync(walls));
	assert.match(s.log('older'), /cannot limit where the apps connect/);
	// there before the release starts: it would let go of the certificates otherwise
	assert.equal(readFileSync(s.at('settings'), 'utf8').trim(), '1');
	const after = s.db();
	const value = after.prepare("SELECT value FROM setting WHERE key = 'dns_provider'").pluck().get();
	after.close();
	assert.deepEqual(JSON.parse(value), {
		kind: 'cloudflare',
		tokenEnc: 'one',
		zones: ['a.test'],
		checkedAt: 'y'
	});
});
