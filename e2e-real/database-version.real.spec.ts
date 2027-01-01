// Databases on a real Docker: moving one to another version with its extra databases and accounts,
// the way back when that fails, and making a lost container again. The agent's operations run from
// this checkout in this process. Root only; everything it makes is removed at the end.
import { mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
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
import { recoverSwaps } from '#lib/server/docker/container-swap.js';
import { setSetting } from '#lib/server/settings.js';
import { changeVersion, finishUpgrade } from '#lib/server/databases/database-upgrade.js';
import { connectionInfo } from '#lib/server/databases/connection.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases,
	secretsOf,
	volumeFor
} from '#lib/server/databases/rows.js';
import { dumpDatabase, listDumps } from '#lib/server/databases/dumps.js';
import { provisionDatabase, rebuildDatabase } from '#lib/server/databases/containers.js';
import {
	RDB_RESTORE_LABEL,
	restoreDatabase,
	sweepRdbRestores
} from '#lib/server/databases/load.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';
import { mongo, sql } from './sql.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-version.real: skipped, it needs root');

const PREFIX = 'atc-real-dbv';
const lines: string[] = [];
const say = (l: string) => void lines.push(l);

describe.skipIf(!ready)('versions and lost containers of databases', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');
	const make = async (engine: string, version: string) => {
		const row = createDatabase(
			databaseInput.parse({ name: `${PREFIX} ${engine} ${version}`, engine, version }),
			db
		);
		// the demo databases of this machine have the first ports
		const moved = { ...row, port: 5900 + listDatabases(db).length };
		await follow(provisionDatabase(moved, { db, agent }), say);
		return { ...moved, made: true };
	};
	const names = () =>
		docker('ps', '-a', '--format', '{{.Names}} {{.State}}')
			.split('\n')
			.filter((n) => n.includes(PREFIX))
			.sort();

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-dbv-'));
		runMigrations(db);
	});
	afterEach((t) => {
		if (t.task.result?.state === 'fail') console.error(lines.join('\n'));
		lines.length = 0;
	});
	afterAll(() => {
		for (const n of names()) docker('rm', '-f', n.split(' ')[0]);
		const volumes = docker('volume', 'ls', '-q')
			.split('\n')
			.filter((v) => v.includes(PREFIX));
		if (volumes.length) docker('volume', 'rm', ...volumes);
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	it('moves PostgreSQL 17 with everything in it to 18 and keeps the old data', async () => {
		const row = await make('postgres', '17-alpine');
		sql(row, 'create table t as select g id from generate_series(1, 1000) g');
		sql(row, "create role reader login password 'r'");
		sql(row, 'create database "Other One" owner reader');
		// what is set on the database and on the role decides whether the app finds its tables
		sql(row, 'create schema shop; create table shop.only_here as select 7 v');
		sql(row, `alter database "${row.dbName}" set search_path to shop, public`);
		sql(row, `alter role ${row.dbUser} set work_mem to '9MB'`);
		const url = connectionInfo(row, secretsOf(row));
		const r = (await follow(changeVersion(row, '18-alpine', { db, agent }), say)) as {
			keptAs: string;
		};
		const now = { ...getDatabase(row.id, db)!, port: row.port };
		expect(now.image).toBe('postgres:18-alpine');
		expect(connectionInfo(now, secretsOf(now))).toEqual(url);
		expect(sql(now, 'show server_version')).toMatch(/^18/);
		expect(sql(now, 'select count(*) from t')).toBe('1000');
		expect(sql(now, 'select current_user', undefined, 'Other One')).toBe(row.dbUser);
		expect(sql(now, 'select v from only_here')).toBe('7');
		expect(sql(now, 'show work_mem')).toBe('9MB');

		// the old one stands by: stopped, without a port, and opens with the same password
		const old = getDatabase(r.keptAs, db)!;
		expect(old).toMatchObject({ image: 'postgres:17-alpine', port: null });
		expect(names()).toEqual(
			[`${old.containerName} created`, `${row.containerName} running`].sort()
		);
		docker('start', old.containerName);
		await expect
			.poll(
				() => {
					try {
						return sql(old, 'select count(*) from t');
					} catch {
						return null;
					}
				},
				{ timeout: 60_000, interval: 1000 }
			)
			.toBe('1000');
		docker('stop', old.containerName);
	});

	it('refuses an older PostgreSQL and goes on as it was', async () => {
		const row = listDatabases(db).find((r) => r.image === 'postgres:18-alpine')!;
		await expect(follow(changeVersion(row, '17-alpine', { db, agent }), say)).rejects.toThrow('17');
		expect(sql(row, 'select count(*) from t')).toBe('1000');
	});

	// regression: PostgreSQL's own format was loaded table by table; a load that ended half
	// way left the tables before the break replaced and the ones after it dropped
	it('leaves every table as it was when a dump of PostgreSQL breaks off half way', async () => {
		const row = await make('postgres', '18-alpine');
		sql(row, 'create table a as select g id from generate_series(1, 1000) g');
		sql(row, 'create table b as select g id, md5(g::text) t from generate_series(1, 20000) g');
		const dump = (await follow(dumpDatabase(row, { db, agent }), say)) as { path: string };
		truncateSync(dump.path, Math.floor(statSync(dump.path).size * 0.6));
		// what the load would replace
		sql(row, 'delete from a where id > 10');
		const [kept] = listDumps(row.id, 10, db);
		await expect(follow(restoreDatabase(row, kept, { db, agent }), say)).rejects.toThrow(
			/restore exited/
		);
		expect(sql(row, 'select count(*) from a')).toBe('10');
		expect(sql(row, 'select count(*) from b')).toBe('20000');
		// all or nothing by itself, and a copy of what was there is taken all the same
		expect(listDumps(row.id, 10, db)).toHaveLength(2);
	});

	// MariaDB ends a transaction at every table it makes: what is there is saved before the load
	it('saves a MariaDB as it is before a dump is loaded into it', async () => {
		const row = await make('mariadb', '11.4');
		sql(row, 'create table t (id int primary key); insert into t values (1), (2)');
		const dump = (await follow(dumpDatabase(row, { db, agent }), say)) as { path: string };
		sql(row, 'insert into t values (3)');
		const [first] = listDumps(row.id, 10, db);
		expect(first.path).toBe(dump.path);
		await follow(restoreDatabase(row, first, { db, agent }), say);
		expect(sql(row, 'select count(*) from t')).toBe('2');
		const saved = listDumps(row.id, 10, db).filter((d) => d.id !== first.id);
		expect(saved.map((d) => d.status)).toEqual(['ok']);
		// the copy has what the load replaced
		await follow(restoreDatabase(row, saved[0], { db, agent, safety: false }), say);
		expect(sql(row, 'select count(*) from t')).toBe('3');
		expect(listDumps(row.id, 10, db)).toHaveLength(2);
	});

	it('runs the old version again when the new one cannot take the data', async () => {
		const row = await make('mariadb', 'lts');
		sql(row, 'create table t (id int); insert into t values (1), (2)');
		const before = names();
		const volumes = docker('volume', 'ls', '-q');
		const broken = {
			call: (op: string, p: { id?: string; stdinFile?: string }, o: never) => {
				if (op === 'docker.exec' && p.stdinFile) return Promise.resolve({ exitCode: 1, bytes: 0 });
				return agent.call(op as never, p as never, o);
			}
		} as unknown as AgentLike;
		await expect(follow(changeVersion(row, '11.4', { db, agent: broken }), say)).rejects.toThrow(
			'restore exited with 1'
		);
		expect(names()).toEqual(before);
		expect(docker('volume', 'ls', '-q')).toBe(volumes);
		expect(getDatabase(row.id, db)!.image).toBe('mariadb:lts');
		await expect
			.poll(
				() => {
					try {
						return sql(row, 'select count(*) from t');
					} catch {
						return null;
					}
				},
				{ timeout: 60_000, interval: 1000 }
			)
			.toBe('2');
	});

	// regression: a dump of one database leaves out what is set on it, and nothing else of the
	// server asked for a dump of everything
	it('moves the settings of a PostgreSQL that has nothing else', async () => {
		const row = await make('postgres', '17-alpine');
		sql(row, 'create schema shop; create table shop.only_here as select 7 v');
		sql(row, `alter database "${row.dbName}" set search_path to shop, public`);
		await follow(changeVersion(row, '18-alpine', { db, agent }), say);
		expect(sql(getDatabase(row.id, db)!, 'select v from only_here')).toBe('7');
	});

	// regression: what the app's account may do beyond its own database was in no dump, an account
	// of its name on another host neither, and the database got the collation of the new server
	it.each([
		['mysql', '8.4', '9', 'utf8mb4_turkish_ci'],
		['mariadb', '10.11', '11.4', 'utf8mb4_turkish_ci']
	])(
		'moves the rights of the app and the collation of %s %s to %s',
		async (engine, from, to, sort) => {
			const row = await make(engine, from);
			const root = (r: DatabaseRow, text: string) =>
				docker(
					'exec',
					'-e',
					`MYSQL_PWD=${secretsOf(r).rootPassword}`,
					r.containerName,
					engine,
					'-uroot',
					'-NB',
					'-e',
					text
				).trim();
			const app = `'${row.dbUser}'@'%'`;
			root(
				row,
				`alter database \`${row.dbName}\` collate ${sort};
				create table \`${row.dbName}\`.old (v varchar(20)); insert into \`${row.dbName}\`.old values ('a');
				create database more; create table more.t (v int); insert into more.t values (4);
				create table more.gone (v int); grant select on more.gone to ${app}; drop table more.gone;
				grant select, insert on more.* to ${app}; grant process on *.* to ${app};
				create user '${row.dbUser}'@'10.%' identified by 'x'; grant select on more.* to '${row.dbUser}'@'10.%'`
			);
			await follow(changeVersion(row, to, { db, agent }), say);
			const now = getDatabase(row.id, db)!;
			expect(sql(now, 'select v from more.t')).toBe('4');
			expect(root(now, `show grants for ${app}`)).toMatch(/GRANT PROCESS ON/);
			expect(root(now, `show grants for '${row.dbUser}'@'10.%'`)).toContain('more');
			// a table made now is compared with one made before
			sql(now, "create table young (v varchar(20)); insert into young values ('a')");
			expect(sql(now, 'select count(*) from old join young on old.v = young.v')).toBe('1');
			expect(
				root(
					now,
					`select default_collation_name from information_schema.schemata where schema_name = '${row.dbName}'`
				)
			).toBe(sort);
			docker('stop', now.containerName);
		}
	);

	it('moves a MySQL with the accounts somebody made, and a MongoDB', async () => {
		const my = await make('mysql', '8.4');
		sql(my, "create table t (v text); insert into t values ('ü')");
		docker(
			'exec',
			'-e',
			`MYSQL_PWD=${secretsOf(my).rootPassword}`,
			my.containerName,
			'mysql',
			'-uroot',
			'-e',
			`create role seer; grant select on \`${my.dbName}\`.* to seer;
			create user 'o''ne'@'%' identified by 'p''w'; grant seer to 'o''ne'; set default role seer to 'o''ne'`
		);
		await follow(changeVersion(my, '9', { db, agent }), say);
		const now = getDatabase(my.id, db)!;
		expect(now.image).toBe('mysql:9');
		expect(sql(now, 'select v from t')).toBe('ü');
		// the other account signs in with the password it had and reads through its role
		const other = { ...now, dbUser: "o'ne", passwordEnc: encryptSecret("p'w") };
		expect(sql(other, 'select v from t')).toBe('ü');
		docker('stop', now.containerName);

		const doc = await make('mongodb', '8.0');
		mongo(doc, 'db.t.insertOne({ v: 1 })');
		await follow(changeVersion(doc, '9.0', { db, agent }), say);
		expect(mongo(getDatabase(doc.id, db)!, 'print(db.version(), db.t.countDocuments())')).toMatch(
			/^9\.0\.\d+ 1$/
		);
	});

	it('moves a key/value store', async () => {
		const row = await make('valkey', '8-alpine');
		expect(sql(row, 'SET k v')).toBe('OK');
		await follow(changeVersion(row, '9-alpine', { db, agent }), say);
		const now = getDatabase(row.id, db)!;
		expect(sql(now, 'GET k')).toBe('v');
		expect(sql(now, 'CONFIG GET appendonly')).toContain('yes');
	});

	// regression: the file was put on the volume in use; one that did not load left the old
	// keys deleted, and a panel that ended between the steps left the store without persistence
	it('loads a key/value file into a copy, and leaves the store alone when the file does not load', async () => {
		// (the port of the record is a demo database's on this machine)
		const row = { ...listDatabases(db).find((r) => r.engine === 'valkey')!, port: null };
		const copies = () =>
			docker('ps', '-a', '--filter', `label=${RDB_RESTORE_LABEL}`, '--format', '{{.Names}}').trim();
		const volumes = () =>
			docker('volume', 'ls', '-q')
				.split('\n')
				.filter((v) => v.startsWith(volumeFor(row.id)))
				.sort();
		// the volume of before the version change is another database's by now
		const before = volumes();
		expect(before).toContain(row.volume);
		expect(sql(row, 'SET kept yes')).toBe('OK');
		await follow(dumpDatabase(row, { db, agent }), say);
		const good = listDumps(row.id, 1, db)[0];
		expect(good.status).toBe('ok');
		expect(sql(row, 'SET later 1')).toBe('OK');

		const bad = join(dirname(good.path), 'bad.rdb');
		writeFileSync(bad, 'this is no database'.repeat(200));
		await expect(
			follow(restoreDatabase(row, { ...good, path: bad }, { db, agent }), say)
		).rejects.toThrow(/did not come up with this file/);
		expect(sql(row, 'GET later')).toBe('1');
		expect(sql(row, 'CONFIG GET appendonly')).toContain('yes');
		expect(copies()).toBe('');
		expect(volumes()).toEqual(before);

		await follow(restoreDatabase(row, good, { db, agent }), say);
		const now = getDatabase(row.id, db)!;
		expect(sql(now, 'GET kept')).toBe('yes');
		expect(sql(now, 'GET later')).toBe('');
		expect(sql(now, 'CONFIG GET appendonly')).toContain('yes');
		expect(now.volume).not.toBe(row.volume);
		const after = [...before.filter((v) => v !== row.volume), now.volume].sort();
		expect(volumes()).toEqual(after);
		expect(copies()).toBe('');

		// the panel ended while the copy was loading: the next start takes it away
		docker(
			'run',
			'-d',
			'--name',
			`${row.containerName}-restoring`,
			'--label',
			`${RDB_RESTORE_LABEL}=${row.id}`,
			'-v',
			`${volumeFor(row.id)}-cut:/data`,
			now.image
		);
		expect(await sweepRdbRestores(agent)).toBe(1);
		expect(copies()).toBe('');
		expect(volumes()).toEqual(after);
		expect(sql(now, 'GET kept')).toBe('yes');
	}, 300_000);

	it('cleans up after a panel that stopped half way', async () => {
		const row = listDatabases(db).find((r) => r.image === 'postgres:18-alpine')!;
		docker('stop', row.containerName);
		docker('rename', row.containerName, `${row.containerName}-atc-old-17`);
		docker(
			'run',
			'-d',
			'--name',
			`${row.containerName}-atc-upgrade-from`,
			// ends at once when told to, as a database does: `sleep` alone is waited for a minute
			'--init',
			'--entrypoint',
			'sleep',
			row.image,
			'600'
		);
		docker(
			'run',
			'-d',
			'--name',
			`${row.containerName}-atc-upgrade-to`,
			// ends at once when told to, as a database does: `sleep` alone is waited for a minute
			'--init',
			'--entrypoint',
			'sleep',
			row.image,
			'600'
		);
		// only what this test made: the panel of this machine looks after its own
		const own = {
			call: async (op: string, p: never, o: never) => {
				const r = (await agent.call(op as never, p, o)) as { containers?: { name: string }[] };
				return r.containers
					? { containers: r.containers.filter((c) => c.name.includes(PREFIX)) }
					: r;
			}
		} as unknown as AgentLike;
		// what the version change wrote down before it began
		setSetting(
			'container_swaps',
			[
				{
					name: row.containerName,
					aside: `${row.containerName}-atc-old-17`,
					start: true,
					upgrade: {
						database: row.id,
						image: 'postgres:19-alpine',
						volume: `${PREFIX}never-filled`,
						oldVolume: row.volume
					}
				}
			],
			db
		);
		expect(await recoverSwaps(own, { db, finishUpgrade: (u) => finishUpgrade(u, db) })).toBe(1);
		expect(names()).toContain(`${row.containerName} running`);
		expect(getDatabase(row.id, db)?.volume).toBe(row.volume);
		expect(names().join()).not.toMatch(/upgrade|atc-old/);
	});

	it('makes a lost container again, and nothing when the data is gone too', async () => {
		const row = listDatabases(db).find((r) => r.image === 'mariadb:lts')!;
		const withPort = { ...row, port: 5950 };
		const containers = async () =>
			(await agent.call('docker.containers', { all: true, managed: false })).containers;
		await expect(
			follow(rebuildDatabase(withPort, { db, agent, containers }), say)
		).rejects.toThrow();
		docker('rm', '-f', row.containerName);
		await follow(rebuildDatabase(withPort, { db, agent, containers }), say);
		expect(sql(withPort, 'select count(*) from t')).toBe('2');

		docker('rm', '-f', row.containerName);
		docker('volume', 'rm', row.volume);
		await expect(follow(rebuildDatabase(withPort, { db, agent, containers }), say)).rejects.toThrow(
			row.volume
		);
		docker('volume', 'create', row.volume);
		await expect(follow(rebuildDatabase(withPort, { db, agent, containers }), say)).rejects.toThrow(
			row.volume
		);
		expect(names().join()).not.toContain(row.containerName);
	});
});
