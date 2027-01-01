import * as m from '#lib/paraglide/messages.js';
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { ANSWER_MS } from './standstill.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { MARIA_LOAD, MYSQL_LOAD, PG_LOAD } from './db-load.js';
import { MONGO_LOAD } from './mongo-load.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ops, type OpName } from '#lib/shared/agent/ops.js';
import { ENGINE_IDS } from '#lib/databases.js';
import {
	allocateDbPort,
	createDatabase,
	databaseInput,
	secretsOf
} from '#lib/server/databases/rows.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { PG_DUMP } from './engines/postgres.js';
import { showsPassword } from './engines/key-value.js';
import { connectionInfo, portAnswers } from './connection.js';
import { dumpDatabase, getDump, pruneAutoDumps, listDumps } from '#lib/server/databases/dumps.js';
import { processorMissing, provisionDatabase } from '#lib/server/databases/containers.js';
import { follow, getJob, resetJobs } from '#lib/server/platform/jobs.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('managed databases', () => {
	afterEach(() => {
		resetJobs();
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('creates rows with generated credentials, slugs and loopback ports', () => {
		const db = testDb();
		const pg = createDatabase(databaseInput.parse({ name: 'Shop DB', engine: 'postgres' }), db);
		expect(pg).toMatchObject({
			id: 'shop-db',
			containerName: 'atc-db-shop-db',
			volume: 'atc-db-shop-db-data',
			port: 5000,
			dbName: 'shop_db',
			dbUser: 'shop_db',
			image: 'postgres:18'
		});
		const s = secretsOf(pg);
		expect(s.password.length).toBeGreaterThan(20);
		expect(s.rootPassword).toBeNull();
		const kv = createDatabase(
			databaseInput.parse({ name: 'Cache', engine: 'valkey', expose: false }),
			db
		);
		expect(kv).toMatchObject({ port: null, dbName: null, dbUser: null, image: 'valkey/valkey:9' });
		// a version only ever lands on the engine's own repository
		const older = createDatabase(
			databaseInput.parse({ name: 'Old', engine: 'postgres', version: '16', expose: false }),
			db
		);
		expect(older.image).toBe('postgres:16');
		expect(() => databaseInput.parse({ name: 'X', engine: 'redis', version: 'nginx:1' })).toThrow();
		const again = createDatabase(databaseInput.parse({ name: 'Shop DB', engine: 'mariadb' }), db);
		expect(again.id).toBe('shop-db-2');
		expect(again.port).toBe(5001);
		expect(secretsOf(again).rootPassword).not.toBeNull();
		expect(allocateDbPort([5000, 5001], { min: 5000, max: 5002 })).toBe(5002);
		expect(() => allocateDbPort([5000], { min: 5000, max: 5000 })).toThrow();
	});

	it('builds image env, dump and restore commands per engine', () => {
		const secrets = { password: 'pw', rootPassword: 'root' };
		expect(
			engineOf({ engine: 'postgres' }).container({ dbName: 'shop', dbUser: 'shop' }, secrets).env
		).toMatchObject({ POSTGRES_PASSWORD: 'pw', POSTGRES_USER: 'shop', POSTGRES_DB: 'shop' });
		// the health check targets the database: without -d pg_isready logs a FATAL every interval
		expect(
			engineOf({ engine: 'postgres' }).container({ dbName: 'shop', dbUser: 'fatality' }, secrets)
				.healthcheck.test
		).toEqual(['pg_isready', '-h', '127.0.0.1', '-U', 'fatality', '-d', 'shop']);
		expect(
			engineOf({ engine: 'mariadb' }).container({ dbName: 'shop', dbUser: 'shop' }, secrets).env
				.MARIADB_ROOT_PASSWORD
		).toBe('root');
		const redis = engineOf({ engine: 'redis' }).container({ dbName: null, dbUser: null }, secrets);
		// regression: arguments are read by every account of the server in the list of processes
		expect(redis.cmd?.join(' ')).not.toContain('pw');
		expect(redis.cmd?.[2]).toBe(
			'exec docker-entrypoint.sh redis-server - --appendonly yes <<EOF\nrequirepass $REDISCLI_AUTH\nEOF'
		);
		expect(showsPassword(redis.cmd ?? [])).toBe(false);
		expect(showsPassword(['redis-server', '--requirepass', 'x'])).toBe(true);
		expect(redis.healthcheck.test).toEqual(['redis-cli', 'ping']);
		expect(redis.env).toEqual({ REDISCLI_AUTH: 'pw' });
		expect(
			engineOf({ engine: 'postgres' }).dump({ dbName: 'shop', dbUser: 'shop' }, secrets)
		).toEqual({
			cmd: ['sh', '-c', PG_DUMP, 'dump', 'shop', 'shop'],
			env: ['PGPASSWORD=pw'],
			ext: 'dump'
		});
		expect(
			engineOf({ engine: 'mariadb' }).dump({ dbName: 'shop', dbUser: 'shop' }, secrets).env
		).toEqual(['MYSQL_PWD=root']);
		expect(engineOf({ engine: 'valkey' }).load({ dbName: null, dbUser: null }, secrets)).toBeNull();
		expect(
			engineOf({ engine: 'postgres' }).load({ dbName: 'shop', dbUser: 'app' }, secrets)?.cmd
		).toEqual([
			'sh',
			'-c',
			PG_LOAD,
			'load',
			'app',
			'shop',
			expect.stringContaining('DROP SCHEMA'),
			''
		]);
		const maria = engineOf({ engine: 'mariadb' }).load({ dbName: 'shop', dbUser: 'app' }, secrets);
		expect(maria?.cmd).toEqual(['sh', '-c', MARIA_LOAD, 'load', 'shop', '', 'app']);
		// the agent takes no longer argument
		for (const script of [PG_LOAD, MARIA_LOAD, MYSQL_LOAD, MONGO_LOAD])
			expect(script.length).toBeLessThan(16_000);
	});

	it('keeps every password of MySQL and MongoDB out of the arguments', () => {
		const secrets = { password: 'pw-1', rootPassword: 'pw-2' };
		const row = { dbName: 'shop', dbUser: 'app' };
		for (const engine of ['mysql', 'mongodb'] as const) {
			const driver = engineOf({ engine });
			const { cmd = [], healthcheck } = driver.container(row, secrets);
			const commands = [
				driver.dump(row, secrets),
				driver.load(row, secrets)!,
				driver.signIn(row, secrets),
				...driver.rename(row, { ...row, dbUser: 'other' }, secrets, 'temp')
			];
			const seen = [...cmd, ...healthcheck.test, ...commands.flatMap((c) => c.cmd)].join(' ');
			expect(seen).not.toMatch(/pw-[12]/);
		}
		const [step] = engineOf({ engine: 'mongodb' }).setPassword(row, secrets, 'pw-3');
		expect(step.cmd.join(' ')).not.toContain('pw-3');
		expect(step.env).toContain('NEXT=pw-3');
	});

	it('says before anything is made that the processor cannot run MongoDB', async () => {
		const on = (cpuinfo: string) => processorMissing('mongodb', () => Promise.resolve(cpuinfo));
		expect(await on('flags\t\t: fpu sse4_2 avx avx2\n')).toBeNull();
		expect(await on('Features\t: fp asimd crc32 atomics\n')).toBeNull();
		// nothing known is no reason to refuse
		expect(await on('')).toBeNull();
		expect(await on('flags\t\t: fpu sse4_2\n')).toContain('MongoDB');
		expect(await on('Features\t: fp asimd evtstrm crc32\n')).toContain('MongoDB');
		expect(await processorMissing('mysql', () => Promise.reject(new Error('read')))).toBeNull();
	});

	// regression: a plain SQL dump was handed to pg_restore, which only reads its own format; before: a newer schema made the load fail, a file that was cut off counted as loaded.
	// (with real servers: e2e-real/database-load.real.spec.ts)
	describe('the SQL a dump becomes', () => {
		const dir = tempDir('db-load-');
		const tool = (name: string, body: string) =>
			writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		tool('pg_restore', 'cat >/dev/null; cat "$DIR/plain"');
		// asked for the roles, or given the load: it answers as a server that took everything
		tool(
			'psql',
			'case "$*" in *pg_roles*) echo app;; *pg_database*) echo 1;; *) cat >"$DIR/in"; echo "$ANSWER";; esac'
		);
		tool(
			'mariadb',
			'case "$*" in *--help*) echo " --sandbox";; *collations*) printf "utf8mb4_turkish_ci\\nuca1400_ai_ci\\n";; *-e*) echo "CHARACTER SET utf8mb4";; *) cat >"$DIR/in"; echo "$ANSWER";; esac'
		);
		const run = (cmd: string[], input: string, answer = 'atc-loaded') => {
			const r = spawnSync(cmd[0], cmd.slice(1), {
				input,
				env: { PATH: `${dir}:/usr/bin:/bin`, DIR: dir, ANSWER: answer },
				encoding: 'utf8'
			});
			return {
				ok: r.status === 0,
				sql: readFileSync(join(dir, 'in'), 'utf8').replaceAll(
					/restrict [0-9a-f]{32}$/gm,
					'restrict KEY'
				),
				said: r.stderr
			};
		};
		const load = (input: string, answer?: string) =>
			run(['sh', '-c', PG_LOAD, 'load', 'app', 'shop', '-- CLEARED'], input, answer);
		const maria = (input: string) =>
			run(['sh', '-c', MARIA_LOAD, 'load', 'shop', '', 'app'], input);
		const made = (name: string, sort: string) =>
			`CREATE DATABASE /*!32312 IF NOT EXISTS*/ \`${name}\` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE ${sort} */;\n`;
		// regression: a database whose tables are in another collation than the default of the server
		// came back with that default, and a table made later did not join the older ones
		it('gives the database the collation the dump names, when the server knows it', () => {
			const sent = (name: string, sort: string) =>
				maria(`-- MariaDB dump 10\n${made(name, sort)}USE \`${name}\`;\n-- Dump completed\n`);
			for (const name of ['shop', 'old'])
				for (const sort of ['utf8mb4_turkish_ci', 'utf8mb4_uca1400_ai_ci'])
					expect(sent(name, sort).sql, `${name} ${sort}`).toContain(
						`\nALTER DATABASE \`shop\` CHARACTER SET utf8mb4 COLLATE ${sort};\n`
					);
			const unknown = sent('shop', 'utf8mb4_0900_ai_ci');
			expect(unknown.sql).not.toContain('ALTER DATABASE');
			expect(unknown.said).toContain('does not know the collation utf8mb4_0900_ai_ci');
		});

		// regression: what the app's account may do beyond its database was in no dump
		it('gives the rights of the app to the account and the database of today', () => {
			const { sql } = maria(
				[
					'-- MariaDB dump 10',
					'-- Dump completed',
					'GRANT SELECT ON `old_db`.`t` TO `other`@`%`;',
					'-- atc: rights of was in old_db',
					'GRANT PROCESS ON *.* TO `was`@`%`;',
					'GRANT SELECT ON `old\\_db`.* TO `was`@`%`;',
					'GRANT SELECT ON `more`.* TO `was`@`%`;',
					"SET DEFAULT ROLE 'r'@'%' TO 'was'@'%';",
					'-- atc: end of rights\n'
				].join('\n')
			);
			expect(sql).toContain('GRANT SELECT ON `old_db`.`t` TO `other`@`%`;');
			expect(sql).toContain('GRANT PROCESS ON *.* TO `app`@`%`;');
			expect(sql).toContain('GRANT SELECT ON `shop`.* TO `app`@`%`;');
			expect(sql).toContain('GRANT SELECT ON `more`.* TO `app`@`%`;');
			expect(sql).toContain("SET DEFAULT ROLE 'r'@'%' TO 'app'@'%';");
		});

		// review: the app writes the text of its procedures, and with the line that begins its rights
		// in one it was given those of the accounts after it
		it('believes the rights of the app only at the end of the dump', () => {
			const begin = '-- atc: rights of boss in shop';
			const end = '-- atc: end of rights';
			const boss = 'GRANT ALL PRIVILEGES ON *.* TO `boss`@`%`;';
			for (const body of [begin, `${begin}\n${boss}\n${end}`, `${begin}\n${boss}`]) {
				const { sql } = maria(
					`-- MariaDB dump 10\nCREATE PROCEDURE p() BEGIN\n${body}\nEND ;;\n-- Dump completed\n${boss}\n`
				);
				expect(sql).toContain(`BEGIN\n${body}\nEND ;;\n-- Dump completed\n${boss}\n`);
				expect(sql).not.toContain('`app`@');
			}
		});

		it('keeps what is set on the role that loads a dump of everything', () => {
			const all = [
				'-- PostgreSQL database cluster dump',
				'DROP ROLE IF EXISTS app;',
				'CREATE ROLE app;',
				"ALTER ROLE app WITH LOGIN PASSWORD 'x';",
				'ALTER ROLE app SET search_path TO shop;',
				"ALTER ROLE app IN DATABASE shop SET work_mem TO '8MB';",
				'-- PostgreSQL database cluster dump complete\n'
			].join('\n');
			const { sql } = load(all);
			expect(sql).not.toMatch(/(DROP|CREATE) ROLE|PASSWORD/);
			expect(sql).toContain('ALTER ROLE app SET search_path TO shop;');
			expect(sql).toContain("ALTER ROLE app IN DATABASE shop SET work_mem TO '8MB';");
		});

		const HEAD = '--\n-- PostgreSQL database dump\n--\n';
		const END = '-- PostgreSQL database dump complete\n';
		const rows = 'COPY public.t (s) FROM stdin;\nALTER TABLE a OWNER TO b;\n100%\\n\n\\.\n';

		// regression: psql stops without a word at an empty statement right after rows, so a dump
		// whose last table has no key could not be loaded
		it('puts no empty statement after the rows a dump ends with', () => {
			for (const after of ['', `\n\n--\n${END}--\n\n`]) {
				const { sql } = load(`${after ? HEAD : ''}${rows}${after}`);
				expect(sql).not.toMatch(/^;$/m);
				expect(sql).toMatch(/\nCOMMIT;\n\\echo atc-loaded\n$/);
			}
			expect(load(`${rows}select 1`).sql).toMatch(/\nselect 1\n;\n/);
		});

		it('is one transaction over an emptied database, without what the server does not know', () => {
			const { ok, sql } = load(
				`${HEAD}DROP TABLE public.t;\nCREATE SCHEMA public;\n${rows}ALTER TABLE public.t OWNER TO stranger;\nGRANT SELECT ON TABLE public.t TO stranger;\nGRANT SELECT ON TABLE public.t TO app;\n${END}`
			);
			expect(ok).toBe(true);
			expect(sql).toBe(
				`\\restrict KEY\nBEGIN;\n--\n-- PostgreSQL database dump\n-- CLEARED\n--\nCREATE SCHEMA IF NOT EXISTS public;\n${rows}GRANT SELECT ON TABLE public.t TO app;\n${END};\n\\unrestrict KEY\nCOMMIT;\n\\echo atc-loaded\n`
			);
		});

		it('is refused by the server when the file is cut off, and never committed', () => {
			for (const cut of [HEAD, HEAD + rows.slice(0, 40)]) {
				const { sql } = load(cut);
				expect(sql).toContain('RAISE EXCEPTION');
				expect(sql).not.toContain('COMMIT');
			}
			// the server did not get to the end
			expect(load(HEAD + END, '').ok).toBe(false);
		});

		it('leaves a few statements of one’s own as they are', () => {
			expect(load(`${rows}DROP TABLE x;\n`).sql).toBe(
				`\\restrict KEY\nBEGIN;\n${rows}DROP TABLE x;\n;\n\\unrestrict KEY\nCOMMIT;\n\\echo atc-loaded\n`
			);
		});

		it("goes by the server's own format through pg_restore", () => {
			writeFileSync(join(dir, 'plain'), `${HEAD}SELECT 1;\n${END}`);
			expect(load('PGDMP\x01\x02').sql).toContain('-- CLEARED\n--\nSELECT 1;\n');
			// pg_restore ended early: no closing line
			writeFileSync(join(dir, 'plain'), '');
			expect(load('PGDMP\x01\x02').sql).toContain('RAISE EXCEPTION');
		});

		// regression: a client without the restriction loaded the file all the same
		it('loads no file from elsewhere with a client that would run its commands', () => {
			const old = tempDir('db-old-');
			const tool = (name: string, body: string) =>
				writeFileSync(join(old, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
			tool(
				'psql',
				'case "$*" in *pg_roles*) echo app;; *) grep -q restrict && exit 3; echo atc-loaded;; esac'
			);
			tool(
				'mariadb',
				'case "$*" in *--help*) ;; *-e*) echo x;; *) cat >/dev/null; echo atc-loaded;; esac'
			);
			const go = (cmd: string[]) =>
				spawnSync(cmd[0], cmd.slice(1), {
					input: 'SELECT 1;\n',
					env: { PATH: `${old}:/usr/bin:/bin` },
					encoding: 'utf8'
				});
			const secrets = { password: 'p', rootPassword: 'r' };
			for (const engine of ['postgres', 'mariadb'] as const) {
				const row = { engine, dbName: 'shop', dbUser: 'app' };
				const foreign = go(engineOf(row).load(row, secrets, true)!.cmd);
				expect(foreign.status, engine).toBe(1);
				expect(foreign.stderr).toContain('too old');
				const own = go(engineOf(row).load(row, secrets)!.cmd);
				expect(own.stderr).not.toContain('too old');
			}
		});

		it('connects to no other server a dump names', () => {
			const all = (line: string) =>
				load(
					`--\n-- PostgreSQL database cluster dump\n--\n${line}\n-- PostgreSQL database cluster dump complete\n`
				).sql;
			const open = '\\unrestrict KEY\n';
			for (const line of [
				'\\encoding SQL_ASCII',
				'\\connect shop',
				`\\connect -reuse-previous=on "dbname='Other One'"`
			])
				expect(all(line)).toContain(`${open}${line}\n\\restrict KEY`);
			for (const line of [
				'\\connect "host=evil.test dbname=x"',
				'\\connect "postgresql://evil.test/x"',
				`\\connect -reuse-previous=on "dbname='x' host='evil.test'"`,
				'\\connect shop app evil.test',
				'\\connect shop \\! id'
			])
				expect(all(line)).toContain(`\n--\n${line}\n`);
		});

		// regression: dumps of hosted servers carry it, and a server without a binary log stops there
		it('leaves out what the other server had replicated', () => {
			const { sql } = maria(
				"-- MySQL dump 10.13\nSET @@GLOBAL.GTID_PURGED=/*!80000 '+'*/ 'a:1-5,\nb:1-3';\nSELECT 1;\n-- Dump completed\n"
			);
			expect(sql).not.toMatch(/GTID|b:1-3/);
			expect(sql).toContain('SELECT 1;');
		});

		it('puts the MariaDB dump of another name into this database', () => {
			const head = '-- MariaDB dump 10.19\n';
			const { ok, sql, said } = maria(
				`${head}CREATE DATABASE /*!32312 IF NOT EXISTS*/ \`other\`;\nUSE \`other\`;\nSELECT 1;\n-- Dump completed\n`
			);
			expect(ok).toBe(true);
			expect(sql).toMatch(/^DROP DATABASE IF EXISTS `shop`; CREATE DATABASE `shop` CHARACTER/);
			expect(sql).not.toContain('`other`');
			expect(sql).toContain("SELECT 'atc-loaded';");
			expect(said).toContain('the dump is of the database other');
			const cut = maria(`${head}SELECT 1;\n`).sql;
			expect(cut).toContain('SIGNAL SQLSTATE');
			expect(cut).not.toContain('atc-loaded');
			expect(maria('SELECT 1;\n').sql).toBe("SELECT 1;\n;\nSELECT 'atc-loaded';\n");
		});
	});

	it('describes connections for docker and host apps', () => {
		const db = testDb();
		const pg = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const info = connectionInfo(pg, { password: 'p@ss' });
		expect(info.urlDocker).toBe('postgresql://shop:p%40ss@atc-db-shop:5432/shop');
		expect(info.urlHost).toBe('postgresql://shop:p%40ss@127.0.0.1:5000/shop');
		const docs = createDatabase(databaseInput.parse({ name: 'Docs', engine: 'mongodb' }), db);
		// the account is of the server, not of the database
		expect(connectionInfo(docs, { password: 'x' }).urlDocker).toBe(
			'mongodb://docs:x@atc-db-docs:27017/docs?authSource=admin&directConnection=true'
		);
		const kv = createDatabase(
			databaseInput.parse({ name: 'Cache', engine: 'redis', expose: false }),
			db
		);
		expect(connectionInfo(kv, { password: 'x' })).toMatchObject({
			urlDocker: 'redis://:x@atc-db-cache:6379',
			urlHost: null
		});
	});

	it('provisions through the agent and records dumps', async () => {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: string[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: unknown) => {
				calls.push(op);
				// what the real agent would refuse must not pass here either
				ops[op].params.parse(params);
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op === 'docker.container.create') return Promise.resolve({ ok: true, id: 'abc' });
				if (op === 'docker.exec') return Promise.resolve({ ok: true, exitCode: 0, bytes: 777 });
				// still setting itself up at the first look
				if (op === 'docker.container.inspect')
					return Promise.resolve({ health: calls.at(-2) === op ? 'healthy' : 'starting' });
				return Promise.resolve({ ok: true });
			})
		} as never;
		const job = provisionDatabase(row, { db, agent, waitMs: 0 });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('ok'));
		expect(calls).toEqual([
			'docker.volumes',
			'docker.network.ensure',
			'docker.image.pull',
			'docker.image.config',
			'docker.container.create',
			'docker.container.inspect',
			'docker.container.inspect',
			// the app's own login
			'docker.exec'
		]);
		const dump = dumpDatabase(row, { db, agent, now: () => new Date('2026-12-14T18:00:00Z') });
		await vi.waitFor(() => expect(getJob(dump.id)?.status).toBe('ok'));
		const rows = listDumps(row.id, 10, db);
		expect(rows[0]).toMatchObject({ status: 'ok', size: 777 });
		expect(rows[0].path).toMatch(/\/dumps\/shop\/20261214T180000Z\.dump$/);
	});

	// regression: the health check takes a refused login for an answer. A first start that stopped half
	// way (a user name too long for MySQL) left no account for the app, and the job said done
	it('is not done while the app cannot sign in, when it was set up just now', async () => {
		const db = testDb();
		const made = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'mysql' }), db);
		const agent = {
			call: (op: OpName, _: unknown, o?: { onEvent?: (e: string, d: unknown) => void }) => {
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op === 'docker.container.inspect') return Promise.resolve({ health: 'healthy' });
				if (op === 'docker.exec') o?.onEvent?.('log', { line: 'ERROR 1130' });
				return Promise.resolve({ ok: true, id: 'abc', exitCode: op === 'docker.exec' ? 1 : 0 });
			}
		} as never;
		const job = provisionDatabase(made, { db, agent, waitMs: 0 });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('failed'));
		expect(getJob(job.id)?.error).toBe(m.db_error_first_sign_in({ error: 'ERROR 1130' }));
		// one with data of before: its password may have been changed by hand
		const again = provisionDatabase({ ...made, made: true }, { db, agent, waitMs: 0 });
		const said: string[] = [];
		await follow(again, (line) => said.push(line));
		// (its log must not send anyone to delete it)
		expect(said).toContain(`-- ${m.db_note_sign_in({ error: 'ERROR 1130' })}`);
	});

	// regression: a database that took the connection and never answered held its dump for good
	it('does not start the dump of a database that stands still', async () => {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const asked: { timeoutMs: number; stdoutFile?: string }[] = [];
		const agent = {
			call: (op: OpName, params: { timeoutMs: number; stdoutFile?: string }) => {
				if (op !== 'docker.exec') return Promise.resolve({ ok: true });
				asked.push(params);
				return Promise.reject(new AgentError('timeout', 'docker exec timed out'));
			}
		} as never;
		const job = dumpDatabase(row, { db, agent });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('failed'));
		expect(asked).toHaveLength(1);
		expect(asked[0]).toMatchObject({ timeoutMs: ANSWER_MS });
		expect(asked[0].stdoutFile).toBeUndefined();
		expect(listDumps(row.id, 5, db)[0]).toMatchObject({
			status: 'failed',
			error: expect.stringContaining('did not answer') as string
		});
	});

	// regression: a dump before every deploy and nothing that ever removed one; an app
	// deployed often filled the disk with dumps of its database
	it('keeps the newest few of the dumps the panel takes by itself, and all of the admin', async () => {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const deleted: string[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: { paths?: string[] }) => {
				if (op === 'fs.delete') deleted.push(...params.paths!.map((x) => x.split('/').pop()!));
				return Promise.resolve({ ok: true, exitCode: 0, bytes: 5 });
			})
		} as never;
		const take = async (minute: number, auto?: 'deploy' | 'load') => {
			const now = () => new Date(Date.UTC(2026, 11, 14, 18, minute));
			const job = dumpDatabase(row, { db, agent, now, auto });
			await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('ok'));
		};
		await take(0);
		await take(1, 'load');
		for (let i = 2; i < 9; i++) await take(i, 'deploy');
		// seven before deploys: the two oldest went; the admin's and the one before a load stay
		expect(deleted).toEqual(['deploy-20261214T180200Z.dump', 'deploy-20261214T180300Z.dump']);
		const names = listDumps(row.id, 50, db).map((d) => d.path.split('/').pop());
		expect(names).toHaveLength(7);
		expect(names).toContain('20261214T180000Z.dump');
		expect(names).toContain('load-20261214T180100Z.dump');
		expect(await pruneAutoDumps(row.id, 'deploy', { db, agent })).toBe(0);
		// found by its id however many newer ones there are
		const oldest = listDumps(row.id, 50, db).at(-1)!;
		expect(getDump(row.id, oldest.id, db)?.path).toBe(oldest.path);
		expect(getDump('other', oldest.id, db)).toBeUndefined();
	});
});

// regression: the connection screen had no way to check that the details work
describe('connection test', () => {
	it('signs in over TCP as the app user, with the password only in the environment', () => {
		for (const engine of ENGINE_IDS) {
			const { cmd, env } = engineOf({ engine }).signIn(
				{ dbName: 'shop', dbUser: 'shop' },
				{ password: 's3cret-pw' }
			);
			expect(cmd.join(' ')).not.toContain('s3cret-pw');
			expect(cmd.join(' ')).toContain(engine === 'postgres' ? '$(hostname)' : '127.0.0.1');
			expect(env.join(' ')).toContain('s3cret-pw');
		}
		expect(
			engineOf({ engine: 'postgres' }).signIn({ dbName: 'shop', dbUser: 'shop' }, { password: 'x' })
				.cmd
		).toEqual(['sh', '-c', expect.stringContaining('exec psql -h'), 'test', 'shop', 'shop']);
	});

	it('tells an open loopback port from a closed one', async () => {
		const { createServer } = await import('node:net');
		const srv = createServer((s) => s.end());
		await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
		const port = (srv.address() as { port: number }).port;
		expect(await portAnswers(port)).toBe(true);
		await new Promise<void>((r) => srv.close(() => r()));
		expect(await portAnswers(port, 500)).toBe(false);
	});
});
