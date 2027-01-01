// Loading dumps into real database servers: over a newer schema, from another server with
// other names and roles, and cut off in the middle. The agent's operations run from this checkout in
// this process. Root only; everything it makes is removed at the end.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { DUMP_SCRIPT, LOAD_SCRIPT } from '#lib/server/backup/backup-docker.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases
} from '#lib/server/databases/rows.js';
import {
	dumpDatabase,
	getDump,
	listDumps,
	registerUploadedDump,
	uploadedDumpPath
} from '#lib/server/databases/dumps.js';
import { rotatePassword, updateDatabase } from '#lib/server/databases/changes.js';
import { testConnection } from '#lib/server/databases/connection.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import { tryLoad } from '#lib/server/databases/trial-load.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';
import { mongo, sql } from './sql.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-load.real: skipped, it needs root');

const PREFIX = 'atc-real-dbl';
const lines: string[] = [];
const say = (l: string) => void lines.push(l);

describe.skipIf(!ready)('a dump loaded into a database in use', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');
	const make = async (engine: string, version: string) => {
		const row = createDatabase(
			databaseInput.parse({ name: `${PREFIX} ${engine} ${version}`, engine, version }),
			db
		);
		const moved = { ...row, port: 5950 + listDatabases(db).length };
		await follow(provisionDatabase(moved, { db, agent }), say);
		return { ...moved, made: true };
	};
	/** A file somebody uploaded, loaded over what is there. */
	const load = async (row: DatabaseRow, name: string, content: string | Buffer) => {
		const path = uploadedDumpPath(row, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content, 'latin1');
		const id = registerUploadedDump(row, path, content.length, db);
		return follow(restoreDatabase(row, getDump(row.id, id, db)!, { db, agent }), say);
	};
	const inside = (row: DatabaseRow, script: string): string =>
		execFileSync('docker', ['exec', row.containerName, 'sh', '-c', script], {
			// byte for byte: a dump may hold more than text
			encoding: 'latin1',
			maxBuffer: 1 << 28
		});
	const kept = (row: DatabaseRow) =>
		listDumps(row.id, 50, db).flatMap((d) => (/\/load-/.test(d.path) ? [d.id] : []));

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-dbl-'));
		runMigrations(db);
	});
	afterEach((t) => {
		if (t.task.result?.state === 'fail') console.error(lines.join('\n'));
		lines.length = 0;
	});
	afterAll(() => {
		const list = (...a: string[]) =>
			docker(...a)
				.split('\n')
				.filter((v) => v.includes(PREFIX));
		for (const n of list('ps', '-a', '--format', '{{.Names}}')) docker('rm', '-f', n);
		for (const v of list('volume', 'ls', '-q')) docker('volume', 'rm', v);
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	// 17: Debian (mawk); 18-alpine: busybox, and the data in another place
	describe.each(['17', '18-alpine'])('PostgreSQL %s', (version) => {
		let row: DatabaseRow;
		beforeAll(async () => {
			row = await make('postgres', version);
			sql(
				row,
				`create extension pgcrypto; create schema shop;
				create table users (id int primary key, name text);
				insert into users values (1, E'a\\nALTER TABLE x OWNER TO y;'), (2, 'GRANT ALL ON b TO nobody;');
				create table shop.items (id serial primary key, owner int references users);
				insert into shop.items (owner) values (1), (2);
				create view shop.v as select * from shop.items;
				select lo_from_bytea(4711, 'large');
				grant usage on schema shop to public; grant select on shop.items to pg_monitor`
			);
		});
		const state = () =>
			sql(
				row,
				`select (select count(*) from users) || ' ' || (select count(*) from shop.items) || ' ' ||
				(select count(*) from pg_class c join pg_namespace n on n.oid = relnamespace
					where relkind = 'r' and nspname in ('public', 'shop', 'late')) || ' ' ||
				(select count(*) from pg_largeobject_metadata) || ' ' ||
				has_table_privilege('pg_monitor', 'shop.items', 'select')`
			);
		const WHOLE = '2 2 2 1 true';
		/** What a deploy after the dump does: a table that refers to an older one, and changed rows. */
		const goOn = () =>
			sql(
				row,
				`create schema late; create table late.t (id int);
				create table orders (id int primary key, buyer int references users);
				insert into users values (3, 'new'); insert into orders values (1, 3);
				select lo_from_bytea(4712, 'later')`
			);

		// regression: "cannot drop constraint users_pkey … other objects depend on it"
		it('takes the place of a schema that went on', async () => {
			expect(state()).toBe(WHOLE);
			await follow(dumpDatabase(row, { db, agent }), say);
			const [dump] = listDumps(row.id, 1, db);
			goOn();
			await follow(restoreDatabase(row, dump, { db, agent }), say);
			expect(state()).toBe(WHOLE);
			// the next migration finds the names free, and an ordinary role may use public as before
			expect(sql(row, "select to_regclass('public.orders') is null")).toBe('t');
			expect(sql(row, "select has_schema_privilege('pg_monitor', 'public', 'usage')")).toBe('t');
			expect(sql(row, 'select name from users where id = 2')).toBe('GRANT ALL ON b TO nobody;');
			expect(sql(row, "select encode(digest('a', 'md5'), 'hex')")).toHaveLength(32);
			// what was there is saved first, whatever is loaded
			expect(kept(row)).toHaveLength(1);
		});

		// regression: psql stopped without a word after the last rows, and nothing was loaded
		it('loads a dump that ends with the rows of a table without a key', async () => {
			await follow(dumpDatabase(row, { db, agent }), say);
			const [before] = listDumps(row.id, 1, db);
			sql(
				row,
				`drop schema shop cascade; drop table users; select lo_unlink(4711);
				drop extension pgcrypto; create table plain (n int); insert into plain values (1), (2)`
			);
			await follow(dumpDatabase(row, { db, agent }), say);
			const last = listDumps(row.id, 5, db).find((d) => d.id !== before.id)!;
			sql(row, 'insert into plain values (3)');
			await follow(restoreDatabase(row, last, { db, agent }), say);
			expect(sql(row, 'select count(*) from plain')).toBe('2');
			await follow(restoreDatabase(row, before, { db, agent }), say);
			expect(state()).toBe(WHOLE);
		});

		it.each(['', '--clean', '--clean --if-exists'])(
			'takes a plain dump of another server (pg_dump %s)',
			async (flags) => {
				const dump = inside(row, `pg_dump ${flags} -U ${row.dbUser} ${row.dbName}`)
					.replaceAll(`OWNER TO ${row.dbUser}`, 'OWNER TO stranger')
					.replaceAll(
						'TO pg_monitor;',
						'TO pg_monitor;\nGRANT SELECT ON TABLE shop.items TO stranger;'
					);
				expect(dump).toContain('TO stranger;');
				goOn();
				const before = kept(row);
				await load(row, 'other.sql', dump);
				expect(state()).toBe(WHOLE);
				// a file from elsewhere: what was there is saved first
				// (only the newest few of these copies stay, so they are told apart, not counted)
				expect(kept(row).filter((id) => !before.includes(id))).toHaveLength(1);
			}
		);

		it('leaves everything as it was when the file is cut off', async () => {
			const dump = inside(row, `pg_dump -U ${row.dbUser} ${row.dbName}`);
			const own = execFileSync(
				'docker',
				['exec', row.containerName, 'pg_dump', '-Fc', '-U', row.dbUser!, row.dbName!],
				{ maxBuffer: 1 << 28 }
			);
			// within a row, between two statements, before the closing line; and the server's own format
			const cuts = [
				dump.indexOf('GRANT ALL ON b'),
				dump.indexOf('CREATE TABLE shop.items'),
				dump.indexOf('-- PostgreSQL database dump complete')
			].map((n) => dump.slice(0, n));
			for (const cut of [...cuts, own.subarray(0, Math.floor(own.length * 0.7))]) {
				await expect(load(row, 'cut.dump', cut)).rejects.toThrow('restore exited');
				expect(state()).toBe(WHOLE);
			}
			expect(lines.join('\n')).toContain('this dump is cut off');
		});

		it('runs a few statements of one’s own on what is there', async () => {
			await load(row, 'more.sql', "insert into users values (9, 'nine');\nselect 1");
			expect(sql(row, 'select count(*) from users')).toBe('3');
			await expect(
				load(row, 'bad.sql', 'delete from users;\nselect nothing from nowhere;')
			).rejects.toThrow('restore exited');
			expect(sql(row, 'select count(*) from users')).toBe('3');
			sql(row, 'delete from users where id = 9');
		});

		// regression: a file from elsewhere could run a shell command in the container
		it('runs no command of the client that a file brings', async () => {
			const evil = `insert into users values (8, 'x') \\! touch /tmp/evil\n;\n\\! touch /tmp/evil\n`;
			await expect(load(row, 'evil.sql', evil)).rejects.toThrow('restore exited');
			const dump = inside(row, `pg_dump -U ${row.dbUser} ${row.dbName}`);
			const all = inside(row, `pg_dumpall --clean --if-exists -U ${row.dbUser}`);
			for (const file of [dump, all, all.replace(/^\\connect \S+$/m, '$& \\! touch /tmp/evil')])
				await expect(
					load(row, 'evil.sql', file.replace(/^CREATE TABLE/m, '\\! touch /tmp/evil\n$&'))
				).rejects.toThrow('restore exited');
			expect(inside(row, 'ls /tmp')).not.toContain('evil');
			// what was half loaded comes back from a whole one
			await load(row, 'all.sql', all);
			expect(state()).toBe(WHOLE);
		});

		it('takes a dump of a whole server, and says when it is cut off', async () => {
			const all = inside(row, `pg_dumpall --clean --if-exists -U ${row.dbUser}`);
			sql(row, 'delete from shop.items');
			await load(row, 'all.sql', all);
			expect(state()).toBe(WHOLE);
			const cut = all.slice(0, all.indexOf('-- PostgreSQL database cluster dump complete'));
			await expect(load(row, 'all.sql', cut)).rejects.toThrow('restore exited');
		});

		// regression: the image lets everybody in on 127.0.0.1, so any password "worked"
		it('tells a wrong password from the right one', () => {
			const test = (password: string): boolean => {
				const { cmd } = engineOf(row).signIn(row, { password });
				try {
					docker('exec', '-e', `PGPASSWORD=${password}`, row.containerName, ...cmd);
					return true;
				} catch {
					return false;
				}
			};
			const right = docker('exec', row.containerName, 'printenv', 'POSTGRES_PASSWORD').trim();
			expect(test(right)).toBe(true);
			expect(test('wrong')).toBe(false);
		});
	});

	describe.each([
		['mariadb', '11.4', 'MARIADB'],
		['mysql', '9', 'MYSQL'],
		['mysql', '8.4', 'MYSQL']
	])('%s %s', (client, version, prefix) => {
		let row: DatabaseRow;
		const tool = client === 'mysql' ? 'mysqldump' : 'mariadb-dump';
		const root = (script: string) =>
			inside(row, `export MYSQL_PWD="$${prefix}_ROOT_PASSWORD"; ${script}`);
		beforeAll(async () => {
			row = await make(client, version);
			sql(
				row,
				`create table t (id int primary key, v text, b blob);
				insert into t values (1, 'a;\\nUSE x;', x'00ff27'), (2, 'ü', null);
				create trigger g before insert on t for each row set new.v = concat(new.v, '!')`
			);
		});
		const state = () =>
			sql(
				row,
				`select concat((select count(*) from t), ' ', (select hex(b) from t where id = 1), ' ',
				(select count(*) from information_schema.tables where table_schema = database()))`
			);
		const WHOLE = '2 00FF27 1';
		const goOn = () => sql(row, "create table later (id int); insert into t values (3, 'c', null)");

		it('takes the place of a schema that went on', async () => {
			await follow(dumpDatabase(row, { db, agent }), say);
			const [dump] = listDumps(row.id, 1, db);
			goOn();
			await follow(restoreDatabase(row, dump, { db, agent }), say);
			expect(state()).toBe(WHOLE);
			sql(row, "insert into t values (5, 'x', null)");
			expect(sql(row, 'select v from t where id = 5')).toBe('x!');
			sql(row, 'delete from t where id = 5');
		});

		// regression: the rights of the app were in no dump; they belong to the account of today
		it('gives the rights of a dump to the account when it has another name by now', async () => {
			await follow(dumpDatabase(row, { db, agent }), say);
			// nothing beyond what every such account has: the dump stays a plain one
			const [plain] = listDumps(row.id, 1, db);
			expect(readFileSync(plain.path, 'latin1')).not.toContain('-- atc: rights');
			const was = `'${row.dbUser}'@'%'`;
			const ask = (text: string) => root(`${client} -uroot -NB <<'SQL'\n${text}\nSQL`).trim();
			ask(`grant process on *.* to ${was}`);
			await follow(dumpDatabase(row, { db, agent }), say);
			const [dump] = listDumps(row.id, 1, db);
			ask(`revoke process on *.* from ${was}; rename user ${was} to 'renamed'@'%'`);
			await follow(restoreDatabase({ ...row, dbUser: 'renamed' }, dump, { db, agent }), say);
			expect(ask("show grants for 'renamed'@'%'")).toMatch(/GRANT PROCESS ON/);
			expect(ask(`select count(*) from mysql.user where user = '${row.dbUser}'`)).toBe('0');
			ask(`revoke process on *.* from 'renamed'@'%'; rename user 'renamed'@'%' to ${was}`);
		});

		// regression: the database of a stack is there before its dump, with the server's collation
		it('takes the dump of a stack with the collation of its databases', () => {
			const ask = (text: string) => root(`${client} -uroot -NBe "${text}"`).trim();
			const sort = () =>
				ask(
					`select default_collation_name from information_schema.schemata where schema_name = '${row.dbName}'`
				);
			const own = sort();
			ask(`alter database ${row.dbName} collate utf8mb4_turkish_ci`);
			inside(row, `{ ${DUMP_SCRIPT.mysql.replace('exec ', '')}\n} >/tmp/all.sql`);
			ask(`alter database ${row.dbName} collate ${own}`);
			inside(row, `{ ${LOAD_SCRIPT.mysql}\n} </tmp/all.sql && rm /tmp/all.sql`);
			expect(sort()).toBe('utf8mb4_turkish_ci');
			ask(`alter database ${row.dbName} collate ${own}`);
		});

		// regression: "No database selected", or a second database the app never sees
		it.each(['', '--databases', '--add-drop-database --databases'])(
			'takes the dump of another server’s database (dump %s)',
			async (flags) => {
				root(
					`${client} -uroot -e 'create database if not exists other'; ${tool} -uroot ${row.dbName} | ${client} -uroot other`
				);
				const dump = root(`${tool} -uroot --triggers ${flags} other`);
				root(`${client} -uroot -e 'drop database other'`);
				goOn();
				await load(row, 'other.sql', dump);
				expect(state()).toBe(WHOLE);
				expect(root(`${client} -uroot -NBe 'show databases'`)).not.toMatch(/^other$/m);
			}
		);

		it('says when the file is cut off', async () => {
			const dump = root(`${tool} -uroot ${row.dbName}`);
			for (const at of ['INSERT INTO', '-- Dump completed'])
				await expect(load(row, 'cut.sql', dump.slice(0, dump.indexOf(at) + 9))).rejects.toThrow(
					'restore exited'
				);
			await load(row, 'whole.sql', dump);
			expect(sql(row, 'select count(*) from t')).toBe('2');
		});

		it('runs no command of the client that a file brings', async () => {
			await load(row, 'evil.sql', 'select 1;\n\\! touch /tmp/evil\n').catch(() => undefined);
			await load(row, 'evil.sql', 'select 1 \\! touch /tmp/evil\n').catch(() => undefined);
			await load(row, 'evil.sql', 'system touch /tmp/evil\n').catch(() => undefined);
			expect(inside(row, 'ls /tmp')).not.toContain('evil');
		});

		it('runs a few statements of one’s own on what is there', async () => {
			await load(row, 'more.sql', "insert into t values (9, 'n', null);\nselect 1");
			expect(sql(row, 'select count(*) from t')).toBe('3');
		});
	});

	describe.each(['9.0', '8.0'])('MongoDB %s', (version) => {
		let row: DatabaseRow;
		const js = (code: string, d = row): string => mongo(d, code);
		const file = (d: { path: string }) => readFileSync(d.path);
		const newest = (d = row) => listDumps(d.id, 1, db)[0];
		beforeAll(async () => {
			row = await make('mongodb', version);
			js(`db.t.insertMany([{ _id: 1, v: 'ü' }, { _id: 2, v: BinData(0, 'AP8n') }]);
				db.t.createIndex({ v: 1 }, { unique: true }); db.createView('w', 't', [])`);
		});
		const state = () =>
			js(
				'print(db.t.countDocuments(), db.t.getIndexes().length, db.getCollectionNames().sort().join())'
			);
		const goOn = () => js('db.later.insertOne({}); db.t.insertOne({ _id: 3, v: 3 })');

		it('takes the place of what went on, with the accounts of its server', async () => {
			js(
				`db.getSiblingDB('admin').createUser({ user: 'zz', pwd: 'e', roles: ['readAnyDatabase'] })`
			);
			await follow(dumpDatabase(row, { db, agent }), say);
			const dump = newest();
			goOn();
			js(`db.getSiblingDB('admin').dropUser('zz')`);
			await follow(restoreDatabase(row, dump, { db, agent }), say);
			expect(state()).toBe('2 2 system.views,t,w');
			expect(kept(row)).toHaveLength(1);
			expect(
				js(`print(db.getSiblingDB('admin').getUsers().users.map((u) => u.user).sort().join())`)
			).toBe(`${row.dbUser},zz`);
		});

		it('takes the dump of another server’s database, without its accounts', async () => {
			const other = await make('mongodb', version);
			js(`db.t.insertMany([{ _id: 1 }]); db.t.createIndex({ v: 1 })`, other);
			await follow(dumpDatabase(other, { db, agent }), say);
			goOn();
			await load(row, 'other.archive', file(newest(other)));
			expect(state()).toBe('1 2 t');
			const seen = js(
				`print(db.getMongo().getDBNames().sort().join(), db.getSiblingDB('admin').getUsers().users.length)`
			);
			expect(seen).toBe(`admin,${row.dbName},config,local 2`);
		});

		it('says when the file is cut off or is no dump', async () => {
			await follow(dumpDatabase(row, { db, agent }), say);
			const dump = file(newest());
			for (const at of [0.3, 0.7, 0.99])
				await expect(
					load(row, 'cut.archive', dump.subarray(0, Math.floor(dump.length * at)))
				).rejects.toThrow('restore exited');
			await load(row, 'whole.archive', dump);
			expect(state()).toBe('1 2 t');
			await expect(load(row, 'text.archive', 'select 1;')).rejects.toThrow('restore exited');
			// nothing was touched for that one
			expect(state()).toBe('1 2 t');
		});

		it('changes the name and the password of the account', async () => {
			await follow(
				updateDatabase(row, { name: row.name, dbUser: 'renamed', expose: true }, { db, agent }),
				say
			);
			row = getDatabase(row.id, db)!;
			expect(state()).toBe('1 2 t');
			const before = row;
			await follow(rotatePassword(row, { db, agent }), say);
			row = getDatabase(row.id, db)!;
			expect(await testConnection(row, agent)).toMatchObject({ login: true });
			expect(await testConnection(before, agent)).toMatchObject({ login: false });
		});

		// regression: the image asks for a second one, and each new container left it behind
		it('has no volume but its own', () => {
			const [{ Mounts }] = JSON.parse(docker('inspect', row.containerName)) as {
				Mounts: { Type: string; Name?: string }[];
			}[];
			expect(Mounts.filter((x) => x.Type === 'volume').map((x) => x.Name)).toEqual([row.volume]);
		});
	});

	describe.each([
		['redis', '8'],
		['valkey', '9']
	])('%s %s', (engine, version) => {
		let row: DatabaseRow;
		const cli = (command: string) =>
			inside(row, `REDISCLI_AUTH=$REDISCLI_AUTH ${engine}-cli --no-auth-warning ${command}`).trim();
		beforeAll(async () => {
			row = await make(engine, version);
			cli('SET visits 1');
		}, 300_000);

		it('is dumped beside its clients, also when nothing changed since', async () => {
			for (let n = 0; n < 2; n++) await follow(dumpDatabase(row, { db, agent }), say);
			const dumps = listDumps(row.id, 5, db);
			expect(dumps).toHaveLength(2);
			for (const d of dumps)
				expect(readFileSync(d.path).toString('latin1')).toMatch(/^REDIS|^VALKEY/);
			// one that is being written by the server itself is waited for
			cli('BGSAVE');
			await follow(dumpDatabase(row, { db, agent }), say);
			expect(listDumps(row.id, 5, db)).toHaveLength(3);
		});

		it('keeps what it held before a file of one’s own takes its place', async () => {
			const [{ path }] = listDumps(row.id, 1, db);
			const file = readFileSync(path);
			cli('SET visits 2');
			const before = kept(row);
			await load(row, 'own.rdb', file.toString('latin1'));
			expect(cli('GET visits')).toBe('1');
			expect(kept(row).filter((id) => !before.includes(id))).toHaveLength(1);
			// and that one brings it back
			const safety = listDumps(row.id, 50, db).find((d) => /\/load-/.test(d.path));
			await follow(restoreDatabase(row, safety!, { db, agent }), say);
			expect(cli('GET visits')).toBe('2');
		});

		it('leaves everything as it was when the file is cut off', async () => {
			const [{ path }] = listDumps(row.id, 1, db);
			const file = readFileSync(path).toString('latin1');
			await expect(load(row, 'cut.rdb', file.slice(0, file.length - 12))).rejects.toThrow();
			expect(cli('GET visits')).toBe('2');
		});
	});

	// what the weekly check of the backups does: a server made for the dump, and nothing left of it
	it.each([
		['postgres', '17'],
		['mariadb', '11.4'],
		['mysql', '9'],
		['mongodb', '9.0']
	])('tries a dump of %s %s in a server of its own', async (engine, version) => {
		const row = await make(engine, version);
		const documents = engine === 'mongodb';
		if (documents) mongo(row, "db.t.insertOne({ v: 'a' })");
		else sql(row, "create table t (id int primary key, name text); insert into t values (1, 'a')");
		await follow(dumpDatabase(row, { db, agent }), say);
		const [{ path }] = listDumps(row.id, 1, db);
		const trials = () =>
			docker('ps', '-a', '--format', '{{.Names}}') + docker('volume', 'ls', '-q');
		await tryLoad(row, path, { a: agent, emit: say });
		expect(trials()).not.toContain('atc-trial-');
		const cut = `${path}.cut`;
		const whole = readFileSync(path);
		writeFileSync(cut, whole.subarray(0, Math.floor(whole.length * 0.6)));
		await expect(tryLoad(row, cut, { a: agent, emit: say })).rejects.toThrow();
		expect(trials()).not.toContain('atc-trial-');
		// the one in use was never touched
		expect(
			documents ? mongo(row, 'print(db.t.countDocuments())') : sql(row, 'select count(*) from t')
		).toBe('1');
	});
});
