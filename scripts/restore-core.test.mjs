// The panel restore (scripts/lib/restore-core.mjs) on real SQLite files, through every way it can
// fail: the disk filling up, a crash or a power cut half way, the panel not starting, a broken
// configuration in the backup. After each one the panel's database and configuration must be whole:
// the old state, or the restored one.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
	checkpoint,
	Crash,
	MARKER,
	pendingRestore,
	RestoreFailed,
	restorePanel,
	undoRestore
} from './lib/restore-core.mjs';
import { watchSyncs } from './lib/durable.mjs';

const Database = createRequire(import.meta.url)('better-sqlite3');

/** A machine: a live WAL database and a configuration, plus a backup of another state. */
function machine() {
	const root = tempDir('atc-restore-');
	const db = join(root, 'var/panel.db');
	const confDir = join(root, 'etc');
	const backupDir = join(root, 'backups');
	const archive = join(root, 'archive');
	for (const d of [join(root, 'var'), confDir, backupDir, join(archive, 'etc')])
		mkdirSync(d, { recursive: true });
	// the live database: WAL mode, the last write still in the WAL
	const live = new Database(db);
	live.pragma('journal_mode = WAL');
	live.pragma('wal_autocheckpoint = 0');
	live.exec('create table setting (key text primary key, value text)');
	live.prepare('insert into setting values (?, ?)').run('state', 'old');
	live.prepare('insert into setting values (?, ?)').run('late', 'only in the wal');
	live.close();
	writeFileSync(join(confDir, 'panel.env'), 'APP_KEY=old\n');
	writeFileSync(join(confDir, 'agent.env'), 'X=old\n');
	// the backup: another state
	const b = new Database(join(archive, 'panel.db'));
	b.exec(
		"create table setting (key text primary key, value text); insert into setting values ('state', 'restored')"
	);
	b.close();
	writeFileSync(join(archive, 'etc/panel.env'), 'APP_KEY=restored\n');
	const running = { panel: true, starts: 0 };
	const deps = {
		db,
		confDir,
		backupDir,
		Database,
		stop: () => (running.panel = false),
		start: () => {
			running.panel = true;
			running.starts++;
		},
		healthy: async () =>
			running.panel && readFileSync(join(confDir, 'panel.env'), 'utf8') !== 'APP_KEY=broken\n',
		owner: () => undefined
	};
	const state = () => {
		const d = new Database(db, { readonly: true });
		try {
			return {
				db: Object.fromEntries(
					d
						.prepare('select key, value from setting')
						.all()
						.map((r) => [r.key, r.value])
				),
				check: d.pragma('integrity_check', { simple: true }),
				conf: readFileSync(join(confDir, 'panel.env'), 'utf8'),
				panel: running.panel
			};
		} finally {
			d.close();
		}
	};
	const old = {
		db: { state: 'old', late: 'only in the wal' },
		check: 'ok',
		conf: 'APP_KEY=old\n',
		panel: true
	};
	return { root, archive, deps, state, old, running };
}

test('restores the backup and keeps the state before it aside', async () => {
	const m = machine();
	try {
		const { before } = await restorePanel(m.archive, m.deps);
		assert.deepEqual(m.state(), {
			db: { state: 'restored' },
			check: 'ok',
			conf: 'APP_KEY=restored\n',
			panel: true
		});
		// a file the backup does not have stays
		assert.equal(readFileSync(join(m.deps.confDir, 'agent.env'), 'utf8'), 'X=old\n');
		// the copy aside holds the old database with what was only in its WAL
		const aside = new Database(join(before, 'panel.db'), { readonly: true });
		assert.equal(
			aside.prepare("select value from setting where key = 'late'").pluck().get(),
			'only in the wal'
		);
		aside.close();
		assert.equal(pendingRestore(m.deps.backupDir), null);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// regression: a copy made in the middle of a restore brought its journal along, and the panel took
// that restore back at its start: with the container and the volume it had made
test('work the copy was made in the middle of does not come back with it', async () => {
	const m = machine();
	try {
		const b = new Database(join(m.archive, 'panel.db'));
		b.pragma('journal_mode = WAL');
		b.exec(
			`insert into setting values ('restore_journal', '{}'), ('backup_started', '[]');
			create table job_queue (id text); insert into job_queue values ('q');
			create table store_install (stack text, pending_update text);
			insert into store_install values ('wiki', 'v1:cut'), ('blog', null);
			create table deploy (id text, status text);
			insert into deploy values ('d', 'running'), ('e', 'ok');
			create table db_dump (path text, status text);
			insert into db_dump values ('/a', 'running'), ('/b', 'ok')`
		);
		b.close();
		const said = [];
		await restorePanel(m.archive, { ...m.deps, note: (line) => said.push(line) });
		assert.deepEqual(m.state().db, { state: 'restored' });
		const d = new Database(m.deps.db, { readonly: true });
		assert.equal(d.prepare('select count(*) from job_queue').pluck().get(), 0);
		// regression: the next start of the panel put the old version of the app over newer data
		assert.equal(d.prepare('select count(pending_update) from store_install').pluck().get(), 0);
		assert.equal(d.prepare('select count(*) from store_install').pluck().get(), 2);
		assert.deepEqual(d.prepare('select status from deploy').pluck().all(), ['failed', 'ok']);
		assert.deepEqual(d.prepare('select path from db_dump').pluck().all(), ['/b']);
		d.close();
		assert.match(
			said[0],
			/restore_journal, backup_started, job_queue, store_install, deploy, db_dump/
		);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// regression: the table of the store apps is older than the column that is emptied: `atc restore`
// refused every copy made in between
test('a copy from before the column of unfinished store updates is restored', async () => {
	const m = machine();
	try {
		const b = new Database(join(m.archive, 'panel.db'));
		b.exec("create table store_install (stack text); insert into store_install values ('wiki')");
		b.close();
		await restorePanel(m.archive, m.deps);
		const d = new Database(m.deps.db, { readonly: true });
		assert.equal(d.prepare('select stack from store_install').pluck().get(), 'wiki');
		d.close();
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// the old restore deleted the database first: a copy that failed left the panel with nothing
test('the disk filling up while the database is written leaves the old state', async () => {
	const m = machine();
	try {
		const full = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
		await assert.rejects(
			restorePanel(m.archive, {
				...m.deps,
				fault: (step) => {
					if (step === 'database') throw full;
				}
			}),
			(e) => e instanceof RestoreFailed && e.undone && /ENOSPC/.test(e.message)
		);
		assert.deepEqual(m.state(), m.old);
		assert.equal(pendingRestore(m.deps.backupDir), null);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

test('the disk filling up before anything changed starts the panel as it was', async () => {
	const m = machine();
	try {
		await assert.rejects(
			restorePanel(m.archive, {
				...m.deps,
				fault: (step) => {
					if (step === 'save') throw new Error('ENOSPC');
				}
			}),
			(e) => e instanceof RestoreFailed && e.undone
		);
		assert.deepEqual(m.state(), m.old);
		assert.deepEqual(readdirSync(m.deps.backupDir), []);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

test('a panel that does not come back puts the old state back', async () => {
	const m = machine();
	try {
		let first = true;
		const deps = {
			...m.deps,
			// the restored panel does not start; the old one does
			healthy: async () => {
				const ok = !first;
				first = false;
				return ok;
			}
		};
		await assert.rejects(
			restorePanel(m.archive, deps),
			(e) => e instanceof RestoreFailed && e.undone
		);
		assert.deepEqual(m.state(), m.old);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

test('a broken configuration in the backup puts the old one back', async () => {
	const m = machine();
	try {
		writeFileSync(join(m.archive, 'etc/panel.env'), 'APP_KEY=broken\n');
		writeFileSync(join(m.archive, 'etc/new.env'), 'ONLY=in the backup\n');
		await assert.rejects(
			restorePanel(m.archive, m.deps),
			(e) => e instanceof RestoreFailed && e.undone
		);
		assert.deepEqual(m.state(), m.old);
		// exactly the old configuration: what the backup brought goes too
		assert.equal(existsSync(join(m.deps.confDir, 'new.env')), false);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// a power cut half way: the process is gone, the marker stays; the next run finishes the way back
for (const step of ['database', 'config', 'start'])
	test(`a power cut before the ${step} step is undone by the next run`, async () => {
		const m = machine();
		try {
			await assert.rejects(
				restorePanel(m.archive, {
					...m.deps,
					fault: (s) => {
						if (s === step) throw new Crash('power cut');
					}
				}),
				Crash
			);
			m.running.panel = false;
			assert.ok(pendingRestore(m.deps.backupDir));
			// every file is whole whatever the step: the database opens and checks out
			assert.equal(m.state().check, 'ok');
			// a new restore refuses to start over an unfinished one
			await assert.rejects(restorePanel(m.archive, m.deps), /did not finish/);
			assert.equal(await undoRestore(m.deps), true);
			assert.deepEqual(m.state(), m.old);
			assert.equal(existsSync(join(m.deps.backupDir, MARKER)), false);
		} finally {
			rmSync(m.root, { recursive: true, force: true });
		}
	});

test('keeps the last three copies of the state before a restore', async () => {
	const m = machine();
	try {
		for (let i = 0; i < 5; i++)
			await restorePanel(m.archive, {
				...m.deps,
				now: () => new Date(Date.UTC(2026, 11, 20, 10, i))
			});
		assert.equal(
			readdirSync(m.deps.backupDir).filter((f) => f.startsWith('before-restore-')).length,
			3
		);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// the marker could not be written (the disk full): the panel stayed stopped
test('a marker that cannot be written starts the panel as it was', async () => {
	const m = machine();
	try {
		await assert.rejects(
			restorePanel(m.archive, {
				...m.deps,
				fault: (step) => {
					if (step === 'marker') throw new Error('ENOSPC: no space left on device');
				}
			}),
			(e) => e instanceof RestoreFailed && e.undone
		);
		assert.deepEqual(m.state(), m.old);
		assert.deepEqual(readdirSync(m.deps.backupDir), []);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// the marker went even when the panel did not come back: nothing said the restore was unfinished
test('keeps the marker while the way back leaves the panel unhealthy', async () => {
	const m = machine();
	try {
		const down = { ...m.deps, healthy: async () => false };
		await assert.rejects(
			restorePanel(m.archive, down),
			(e) => e instanceof RestoreFailed && !e.undone
		);
		assert.ok(pendingRestore(m.deps.backupDir));
		assert.equal(await undoRestore(down), false);
		assert.ok(pendingRestore(m.deps.backupDir));
		// once it answers, the way back finishes
		assert.equal(await undoRestore(m.deps), true);
		assert.equal(pendingRestore(m.deps.backupDir), null);
		assert.deepEqual(m.state(), m.old);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// regression: with the copy of the state before removed (by hand, to make room), `--undo`
// took "no copy of the database" for "there was no database" and deleted the one that ran
test('the way back touches nothing when the copy it goes back to is gone', async () => {
	const m = machine();
	try {
		const down = { ...m.deps, healthy: async () => false };
		await assert.rejects(restorePanel(m.archive, down), RestoreFailed);
		const pending = pendingRestore(m.deps.backupDir);
		assert.equal(pending.hadDb, true);
		// the database of that copy alone, then the whole copy
		const kept = readFileSync(join(pending.before, 'panel.db'));
		rmSync(join(pending.before, 'panel.db'));
		const starts = m.running.starts;
		const runs = m.state();
		await assert.rejects(undoRestore(m.deps), /is gone/);
		rmSync(pending.before, { recursive: true });
		await assert.rejects(undoRestore(m.deps), /is gone/);
		assert.equal(m.running.starts, starts);
		assert.deepEqual(m.state(), runs);
		assert.ok(pendingRestore(m.deps.backupDir));
		// a server that had no database before the restore: the marker says so, and it goes
		mkdirSync(join(pending.before, 'etc'), { recursive: true });
		writeFileSync(join(pending.before, 'etc/panel.env'), 'APP_KEY=old\n');
		writeFileSync(
			join(m.deps.backupDir, 'restore-pending.json'),
			JSON.stringify({ ...pending, hadDb: false })
		);
		assert.equal(await undoRestore(m.deps), true);
		assert.equal(existsSync(m.deps.db), false);
		assert.ok(kept.length > 0);
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});

// the marker and the copy it points to were relied on before they were on the disk: a power cut
// could leave a marker without content, or no marker at all for a restore half done
test('the marker and the copy before it are synced before anything changes', async () => {
	const m = machine();
	const synced = [];
	watchSyncs((path) => synced.push(path));
	try {
		let atDatabase = [];
		const { before } = await restorePanel(m.archive, {
			...m.deps,
			fault: (step) => {
				if (step === 'database') atDatabase = [...synced];
			}
		});
		const marker = join(m.deps.backupDir, MARKER);
		// a copied file is synced under its temporary name, before the rename that puts it in place
		for (const path of [
			join(before, 'panel.db.restore-tmp'),
			join(before, 'etc', 'panel.env.restore-tmp'),
			join(before, 'etc'),
			before,
			marker,
			m.deps.backupDir
		])
			assert.ok(atDatabase.includes(path), `${path} synced before the database is replaced`);
		// the marker's own sync comes before its directory's
		assert.ok(atDatabase.lastIndexOf(marker) < atDatabase.lastIndexOf(m.deps.backupDir));
		// its removal is synced too: a marker back after a power cut would undo a restore that worked
		assert.equal(synced.at(-1), m.deps.backupDir);
		assert.equal(existsSync(marker), false);
	} finally {
		watchSyncs(null);
		rmSync(m.root, { recursive: true, force: true });
	}
});

// the checkpoint's answer was never read: a busy one left the last writes in the WAL, and the
// copy aside missed them
test('a database still in use is not copied: the checkpoint result is checked', async () => {
	const m = machine();
	const reader = new Database(m.deps.db);
	try {
		// a reader in a transaction keeps a TRUNCATE checkpoint from finishing
		reader.exec('begin');
		reader.prepare('select * from setting').all();
		const w = new Database(m.deps.db);
		w.pragma('wal_autocheckpoint = 0');
		w.prepare("insert into setting values ('later', 'x')").run();
		w.close();
		assert.throws(
			() => checkpoint(Database, m.deps.db, { tries: 2, waitMs: 1, timeoutMs: 1 }),
			/could not be checkpointed \(busy 1/
		);
		await assert.rejects(
			restorePanel(m.archive, { ...m.deps, checkpoint: { tries: 2, waitMs: 1, timeoutMs: 1 } }),
			(e) => e instanceof RestoreFailed && e.undone && /could not be checkpointed/.test(e.message)
		);
		assert.equal(m.running.panel, true);
		reader.exec('commit');
		assert.deepEqual(checkpoint(Database, m.deps.db), { busy: 0, log: 0, checkpointed: 0 });
	} finally {
		reader.close();
		rmSync(m.root, { recursive: true, force: true });
	}
});

// a damaged panel.db could not be checkpointed, so the one command that would replace it refused
for (const [what, damage] of [
	['not a database any more', (file) => writeFileSync(file, 'x'.repeat(8192))],
	['cut short', (file) => writeFileSync(file, readFileSync(file).subarray(0, 4096 + 100))]
])
	test(`a good copy replaces a database that is ${what}`, async () => {
		const m = machine();
		const notes = [];
		try {
			const d = new Database(m.deps.db);
			d.pragma('wal_checkpoint(TRUNCATE)');
			d.close();
			damage(m.deps.db);
			writeFileSync(`${m.deps.db}-wal`, 'what was left of the log');
			const broken = readFileSync(m.deps.db);
			// the copy holds the database alone: the configuration in place stays
			rmSync(join(m.archive, 'etc'), { recursive: true });
			const { before } = await restorePanel(m.archive, {
				...m.deps,
				note: (line) => notes.push(line)
			});
			assert.deepEqual(m.state(), {
				db: { state: 'restored' },
				check: 'ok',
				conf: 'APP_KEY=old\n',
				panel: true
			});
			// what was there is kept, for whoever wants to read it out
			assert.deepEqual(readFileSync(join(before, 'panel.db')), broken);
			assert.match(notes.join(), /damaged/);
		} finally {
			rmSync(m.root, { recursive: true, force: true });
		}
	});

test('a failed restore over a damaged database puts the same files back', async () => {
	const m = machine();
	try {
		writeFileSync(m.deps.db, 'garbage');
		writeFileSync(`${m.deps.db}-wal`, 'log');
		await assert.rejects(
			restorePanel(m.archive, { ...m.deps, healthy: async () => false }),
			RestoreFailed
		);
		assert.equal(readFileSync(m.deps.db, 'utf8'), 'garbage');
		assert.equal(readFileSync(`${m.deps.db}-wal`, 'utf8'), 'log');
	} finally {
		rmSync(m.root, { recursive: true, force: true });
	}
});
