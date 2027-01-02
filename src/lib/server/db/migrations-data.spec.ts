import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb, MIGRATIONS_FOLDER, runMigrations, type Db } from './index.js';

// regression: every test migrated an empty database, and the update tests updated an empty
// installation. A migration that moves rows wrong, or cannot run over rows that are there, passed
// all of them and showed on the servers that hold data.

type Entry = { idx: number; tag: string };
type Journal = { entries: Entry[] };
const journal = JSON.parse(
	readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8')
) as Journal;
const made: string[] = [];
afterAll(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A folder of migrations that ends before the one named: the schema an older release left. */
function folderBefore(tag: string): string {
	const upTo = journal.entries.findIndex((e) => e.tag.startsWith(tag));
	if (upTo < 0) throw new Error(`no migration ${tag}`);
	return folderOf(upTo);
}
function folderOf(count: number): string {
	const dir = tempDir('atc-migrations-');
	made.push(dir);
	mkdirSync(join(dir, 'meta'));
	const entries = journal.entries.slice(0, count);
	for (const e of entries)
		cpSync(join(MIGRATIONS_FOLDER, `${e.tag}.sql`), join(dir, `${e.tag}.sql`));
	writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }));
	return dir;
}

type Column = {
	name: string;
	type: string;
	notnull: number;
	dflt_value: string | null;
	pk: number;
};
const all = <T>(db: Db, q: string, ...args: unknown[]): T[] =>
	db.$client.prepare(q).all(...args) as T[];
const columnsOf = (db: Db, table: string) => all<Column>(db, `pragma table_info("${table}")`);

/** A value a column takes whatever it is for: dates as dates, text that also reads as a JSON list. */
function filler(c: Column): unknown {
	const type = c.type.toLowerCase();
	if (type.includes('int')) return 1;
	if (type.includes('real') || type.includes('num')) return 1.5;
	if (type.includes('blob')) return Buffer.from([0]);
	return /(_at|^at|until)$/.test(c.name) ? '2026-01-02T03:04:05.000Z' : '[]';
}
/** One row with every required column filled; `given` names what the test is about. */
function seed(db: Db, table: string, given: Record<string, unknown> = {}): void {
	const every = columnsOf(db, table);
	const columns = every.filter(
		(c) => c.name in given || (c.notnull === 1 && c.dflt_value === null) || c.pk > 0
	);
	// (an integer key of its own is given by SQLite)
	const rowid = every.filter((c) => c.pk > 0).length === 1;
	const named = columns.filter(
		(c) => c.name in given || !(rowid && c.pk > 0 && c.type.toLowerCase() === 'integer')
	);
	if (named.length === 0) {
		db.$client.prepare(`insert into "${table}" default values`).run();
		return;
	}
	const names = named.map((c) => `"${c.name}"`).join(', ');
	db.$client
		.prepare(`insert into "${table}" (${names}) values (${named.map(() => '?').join(', ')})`)
		.run(...named.map((c) => (c.name in given ? given[c.name] : filler(c))));
}
const tablesOf = (db: Db) =>
	all<{ name: string }>(
		db,
		"select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'"
	).map((t) => t.name);

/** A database as the release before the migration left it, for the test to fill. */
function before(tag: string): Db {
	const db = createDb(':memory:');
	runMigrations(db, folderBefore(tag));
	// rows are written one table at a time, parents not always first
	db.$client.pragma('foreign_keys = OFF');
	return db;
}
function finish(db: Db): void {
	db.$client.pragma('foreign_keys = ON');
	runMigrations(db);
}

describe('migrations over a database that holds rows', () => {
	it('every migration runs over a row in every table of its time', () => {
		const db = createDb(':memory:');
		for (let count = 1; count <= journal.entries.length; count++) {
			const tag = journal.entries[count - 1]?.tag ?? '';
			try {
				db.$client.pragma('foreign_keys = ON');
				runMigrations(db, folderOf(count));
			} catch (e) {
				throw new Error(`${tag} does not run over rows that are there: ${String(e)}`, {
					cause: e
				});
			}
			db.$client.pragma('foreign_keys = OFF');
			for (const table of tablesOf(db)) {
				const [{ n }] = all<{ n: number }>(db, `select count(*) as n from "${table}"`) as [
					{ n: number }
				];
				if (n === 0) seed(db, table);
			}
		}
		// the last schema is the one the panel runs with
		expect(tablesOf(db)).toEqual(
			(() => {
				const fresh = createDb(':memory:');
				runMigrations(fresh);
				return tablesOf(fresh);
			})()
		);
	});

	it('0012: the one backup repository of old becomes the first of the list, its runs with it', () => {
		const db = before('0012');
		seed(db, 'setting', { key: 'backup_repo_enc', value: '"sealed"' });
		seed(db, 'backup_run');
		finish(db);
		expect(all(db, 'select id, config_enc from backup_repo')).toEqual([
			{ id: 'main', config_enc: 'sealed' }
		]);
		expect(all(db, 'select repo_id from backup_run')).toEqual([{ repo_id: 'main' }]);
		expect(all(db, "select 1 from setting where key = 'backup_repo_enc'")).toEqual([]);
	});

	it('0024: a check its owner changed stays under the name of its site, an untouched one goes', () => {
		const db = before('0024');
		seed(db, 'site', { id: 'site-1', name: 'shop' });
		const untouched = {
			target_kind: 'site',
			target_id: 'site-1',
			url_custom: 0,
			interval_min: 5,
			timeout_ms: 10000,
			expect_status: null,
			keyword: null,
			enabled: 1
		};
		seed(db, 'uptime_check', { id: 'auto', ...untouched });
		seed(db, 'uptime_check', { id: 'mine', ...untouched, interval_min: 1 });
		finish(db);
		expect(all(db, 'select id, name from uptime_check')).toEqual([{ id: 'mine', name: 'shop' }]);
	});

	it('0026: a task remembers the end of its last run', () => {
		const db = before('0026');
		seed(db, 'task', { id: 'task-1' });
		seed(db, 'task', { id: 'task-2' });
		const ran = (inv: string, finished_at: string) =>
			seed(db, 'task_run', { task_id: 'task-1', inv, finished_at });
		ran('inv-1', '2026-03-01T10:00:00.000Z');
		ran('inv-2', '2026-03-02T10:00:00.000Z');
		finish(db);
		expect(all(db, 'select id, collected_until from task order by id')).toEqual([
			{ id: 'task-1', collected_until: '2026-03-02T10:00:00.000Z' },
			{ id: 'task-2', collected_until: null }
		]);
	});

	it('0028: the usage history of the applications moves to the shared table', () => {
		const db = before('0028');
		for (const at of ['2026-03-01T10:00:00.000Z', '2026-03-01T10:01:00.000Z'])
			seed(db, 'app_usage_sample', {
				app_id: 'app-1',
				bucket: '1m',
				at,
				cpu_pct: 12.5,
				mem_bytes: 4096
			});
		finish(db);
		expect(
			all(db, 'select kind, target, bucket, at, cpu_pct, mem_bytes from usage_sample order by at')
		).toEqual([
			{
				kind: 'app',
				target: 'app-1',
				bucket: '1m',
				at: '2026-03-01T10:00:00.000Z',
				cpu_pct: 12.5,
				mem_bytes: 4096
			},
			{
				kind: 'app',
				target: 'app-1',
				bucket: '1m',
				at: '2026-03-01T10:01:00.000Z',
				cpu_pct: 12.5,
				mem_bytes: 4096
			}
		]);
	});

	it('0030: the measurements of an hour gone by are added up, failed ones without their time', () => {
		const db = before('0030');
		seed(db, 'uptime_check', { id: 'check-1' });
		const sample = (at: string, ok: number, ms: number) =>
			seed(db, 'uptime_sample', { check_id: 'check-1', at, ok, ms });
		sample('2026-03-01T10:05:00.000Z', 1, 100);
		sample('2026-03-01T10:35:00.000Z', 1, 300);
		sample('2026-03-01T10:55:00.000Z', 0, 9000);
		sample('2026-03-01T11:05:00.000Z', 1, 50);
		finish(db);
		expect(all(db, 'select check_id, at, n, ok, ms_sum from uptime_hour order by at')).toEqual([
			{ check_id: 'check-1', at: '2026-03-01T10:00:00.000Z', n: 3, ok: 2, ms_sum: 400 },
			{ check_id: 'check-1', at: '2026-03-01T11:00:00.000Z', n: 1, ok: 1, ms_sum: 50 }
		]);
	});

	it('0035: a template an application was installed from outlives its catalog', () => {
		const db = before('0035');
		const template = (id: string) => ({ id, name: id, compose: 'services: {}' });
		seed(db, 'store_catalog', {
			id: 'cat-1',
			templates: JSON.stringify([template('wiki'), template('unused')])
		});
		seed(db, 'store_install', {
			stack: 'wiki',
			source: 'catalog:cat-1',
			template_id: 'wiki'
		});
		seed(db, 'store_install', { stack: 'own', source: 'custom', template_id: 'own' });
		finish(db);
		expect(all(db, 'select id, template from store_template')).toEqual([
			{ id: 'wiki', template: JSON.stringify(template('wiki')) }
		]);
		expect(all(db, 'select stack, source from store_install order by stack')).toEqual([
			{ stack: 'own', source: 'custom' },
			{ stack: 'wiki', source: 'custom' }
		]);
	});

	it('0038: an application of old keeps what its check accepted, a new one gets the default', () => {
		const db = before('0038');
		seed(db, 'app', { id: 'old' });
		finish(db);
		db.$client.pragma('foreign_keys = OFF');
		seed(db, 'app', { id: 'new', name: 'new-app', port: 4999 });
		expect(all(db, 'select id, health_statuses from app order by id')).toEqual([
			{ id: 'new', health_statuses: '200-399' },
			{ id: 'old', health_statuses: '200-499' }
		]);
	});

	it('0076: a watched server keeps the identity it gave, one of two rows for a machine', () => {
		const db = before('0076');
		const of = (id: string) => JSON.stringify({ figures: { id }, alerts: [] });
		seed(db, 'remote_server', { id: 'a', name: 'a', answer: of('m1') });
		seed(db, 'remote_server', { id: 'b', name: 'b', answer: of('m1') });
		seed(db, 'remote_server', { id: 'c', name: 'c', answer: '{}' });
		seed(db, 'remote_server', { id: 'd', name: 'd', answer: of('m2') });
		finish(db);
		expect(all(db, 'select id, machine from remote_server order by id')).toEqual([
			{ id: 'a', machine: 'm1' },
			{ id: 'b', machine: null },
			{ id: 'c', machine: null },
			{ id: 'd', machine: 'm2' }
		]);
	});
});

it('0094: the DNS provider becomes the first DNS account, and no setting is left', () => {
	const db = before('0094_dns_accounts');
	const value = { kind: 'hetzner', tokenEnc: 'secret', zones: ['a.test'], checkedAt: '2027-01-01' };
	seed(db, 'setting', { key: 'dns_provider', value: JSON.stringify(value), updated_at: '2026' });
	finish(db);
	expect(all(db, 'select * from dns_account')).toEqual([
		{
			id: 'hetzner',
			name: 'Hetzner',
			kind: 'hetzner',
			token_enc: 'secret',
			zones: '["a.test"]',
			checked_at: '2027-01-01',
			created_at: '2026'
		}
	]);
	expect(all(db, "select key from setting where key = 'dns_provider'")).toEqual([]);
});

// regression: 0024 deleted checks with foreign keys off; servers that had passed it kept the rows
it('0087: what was measured for a check that is gone goes', () => {
	const db = before('0087_uptime_without_check');
	seed(db, 'uptime_check', { id: 'there' });
	for (const check_id of ['there', 'gone'])
		for (const table of ['uptime_sample', 'uptime_hour', 'uptime_gap'])
			seed(db, table, { check_id });
	finish(db);
	for (const table of ['uptime_sample', 'uptime_hour', 'uptime_gap'])
		expect(all(db, `select check_id from ${table}`), table).toEqual([{ check_id: 'there' }]);
});

// regression: a power cut in the middle of an update had no test. Each migration is broken off
// at its end once: nothing of it may stay, and the next start goes through
it('a migration that is cut off leaves the database as it was, and the next start finishes it', () => {
	const db = createDb(':memory:');
	const shape = () =>
		all<{ sql: string | null }>(db, 'select sql from sqlite_master order by name, sql');
	for (let count = 1; count <= journal.entries.length; count++) {
		const { tag } = journal.entries[count - 1];
		const cut = folderOf(count);
		appendFileSync(join(cut, `${tag}.sql`), '\n--> statement-breakpoint\nselect * from no_such;');
		const was = shape();
		expect(() => runMigrations(db, cut), tag).toThrow('no_such');
		if (count > 1) expect(shape(), tag).toEqual(was);
		runMigrations(db, folderOf(count));
	}
	const whole = createDb(':memory:');
	runMigrations(whole);
	expect(shape()).toEqual(all(whole, 'select sql from sqlite_master order by name, sql'));
});

// regression: `PRAGMA foreign_keys=OFF` in a migration does nothing inside the transaction all of them
// run in, so making a table anew deleted every row that pointed at it
it('keeps the rows that point at a table a migration makes anew', () => {
	const dir = tempDir('atc-migrations-');
	made.push(dir);
	mkdirSync(join(dir, 'meta'));
	const files = [
		'CREATE TABLE owner (id integer PRIMARY KEY);--> statement-breakpoint\n' +
			'CREATE TABLE thing (id integer PRIMARY KEY, owner_id integer NOT NULL REFERENCES owner(id) ON DELETE CASCADE);',
		'PRAGMA foreign_keys=OFF;--> statement-breakpoint\n' +
			'CREATE TABLE __new_owner (id integer PRIMARY KEY, name text);--> statement-breakpoint\n' +
			'INSERT INTO __new_owner(id) SELECT id FROM owner;--> statement-breakpoint\n' +
			'DROP TABLE owner;--> statement-breakpoint\n' +
			'ALTER TABLE __new_owner RENAME TO owner;--> statement-breakpoint\n' +
			'PRAGMA foreign_keys=ON;',
		"DELETE FROM owner WHERE name = 'gone';",
		'DELETE FROM thing WHERE owner_id = 77;--> statement-breakpoint\nDELETE FROM owner WHERE id = 1;'
	];
	const upTo = (n: number) => {
		files.slice(0, n).forEach((sql, i) => writeFileSync(join(dir, `000${i}_x.sql`), sql));
		const entries = files.slice(0, n).map((_, idx) => ({
			idx,
			version: '6',
			when: idx + 1,
			tag: `000${idx}_x`,
			breakpoints: true
		}));
		writeFileSync(
			join(dir, 'meta/_journal.json'),
			JSON.stringify({ version: '7', dialect: 'sqlite', entries })
		);
	};
	const db = createDb(':memory:');
	upTo(1);
	runMigrations(db, dir);
	db.$client.exec('insert into owner values (1); insert into thing values (1, 1), (2, 1)');
	upTo(2);
	runMigrations(db, dir);
	expect(db.$client.prepare('select count(*) from thing').pluck().get()).toBe(2);
	expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
	expect(() => db.$client.exec('insert into thing values (3, 9)')).toThrow(/FOREIGN KEY/);

	// regression: rows a migration left without their owner were only written to the log, and the
	// panel went on with them
	db.$client.exec("insert into owner values (2, 'gone'); insert into thing values (3, 2)");
	upTo(3);
	expect(() => runMigrations(db, dir)).toThrow('they belong to in thing');
	expect(db.$client.prepare('select count(*) from owner').pluck().get()).toBe(2);
	expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
	// one that was there before is not the migration's doing
	db.$client.exec('delete from thing where id = 3');
	db.$client.pragma('foreign_keys = OFF');
	db.$client.exec('insert into thing values (4, 77)');
	db.$client.pragma('foreign_keys = ON');
	runMigrations(db, dir);
	expect(db.$client.prepare('select count(*) from owner').pluck().get()).toBe(1);

	// regression: counted by table, a link that was repaired hid one that was broken
	db.$client.exec('delete from thing where id = 2');
	upTo(4);
	expect(() => runMigrations(db, dir)).toThrow('they belong to in thing');
	expect(db.$client.prepare('select owner_id from thing order by id').pluck().all()).toEqual([
		1, 77
	]);
});

// the figures of before are weighed like the ones to come: each look by the interval of its check
it('gives the looks of before the time they stand for', () => {
	const db = createDb(':memory:');
	runMigrations(db, folderBefore('0090'));
	const at = '2026-12-30T10:00:00.000Z';
	seed(db, 'uptime_check', { id: 'c1', interval_min: 5 });
	seed(db, 'uptime_sample', { check_id: 'c1', at, ok: 1 });
	seed(db, 'uptime_hour', { check_id: 'c1', at, n: 12, ok: 9 });
	runMigrations(db);
	expect(all(db, 'select secs from uptime_sample')).toEqual([{ secs: 300 }]);
	expect(all(db, 'select secs, ok_secs from uptime_hour')).toEqual([{ secs: 3600, ok_secs: 2700 }]);
});
