import { ANSWER_MS } from './standstill.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { settledNow } from '#lib/server/platform/turns-testing.js';
import * as m from '#lib/paraglide/messages.js';
import { MARIA_LOAD, MYSQL_LOAD, PG_LOAD } from './db-load.js';
import { MONGO_LOAD } from './mongo-load.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ops, type OpName } from '#lib/shared/agent/ops.js';
import { dataPathOf, ENGINE_IDS, suggestedDbMemoryMb } from '#lib/databases.js';
import {
	allocateDbPort,
	createDatabase,
	databaseInput,
	getDatabase,
	secretsOf,
	busyDbPorts
} from '#lib/server/databases/rows.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { PG_DUMP } from './engines/postgres.js';
import { rdbRestoreScript, showsPassword } from './engines/key-value.js';
import { connectionInfo, portAnswers } from './connection.js';
import {
	dumpDatabase,
	getDump,
	pruneAutoDumps,
	listDumps,
	uploadExtension
} from '#lib/server/databases/dumps.js';
import {
	processorMissing,
	provisionDatabase,
	upgradeDatabase
} from '#lib/server/databases/containers.js';
import {
	updateDatabase,
	applyPatch,
	rotatePassword,
	settleOnceUp,
	settlePendingDatabases
} from '#lib/server/databases/changes.js';
import { restoreToNewDatabase } from '#lib/server/databases/load.js';
import { claimDatabase, DatabaseBusyError, shareDatabase } from '#lib/server/databases/holds.js';
import { getJob, resetJobs } from '#lib/server/platform/jobs.js';
import { database as databaseTable } from '#lib/server/db/schema.js';
import { encryptSecret } from '#lib/server/crypto.js';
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
		expect(maria?.cmd).toEqual(['sh', '-c', MARIA_LOAD, 'load', 'shop', '']);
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
		const dir = mkdtempSync(join(tmpdir(), 'db-load-'));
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
			'case "$*" in *--help*) echo " --sandbox";; *-e*) echo "CHARACTER SET utf8mb4";; *) cat >"$DIR/in"; echo "$ANSWER";; esac'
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
		const maria = (input: string) => run(['sh', '-c', MARIA_LOAD, 'load', 'shop'], input);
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
			const old = mkdtempSync(join(tmpdir(), 'db-old-'));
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
			'docker.container.inspect'
		]);
		const dump = dumpDatabase(row, { db, agent, now: () => new Date('2026-12-14T18:00:00Z') });
		await vi.waitFor(() => expect(getJob(dump.id)?.status).toBe('ok'));
		const rows = listDumps(row.id, 10, db);
		expect(rows[0]).toMatchObject({ status: 'ok', size: 777 });
		expect(rows[0].path).toMatch(/\/dumps\/shop\/20261214T180000Z\.dump$/);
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

describe('updating the image of a database', { timeout: 20_000 }, () => {
	afterEach(resetJobs);

	async function upgrade(o: { imageUpdate: boolean; dumpExit?: number; health?: string }) {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: string[] = [];
		const agent = {
			call: (op: string, params: { action?: string }) => {
				calls.push(params.action ?? op);
				if (op === 'docker.exec') return Promise.resolve({ exitCode: o.dumpExit ?? 0, bytes: 5 });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ health: o.health ?? 'healthy', state: 'running' });
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const containers = () =>
			Promise.resolve([
				{ name: row.containerName, state: 'running', imageUpdate: o.imageUpdate }
			] as never);
		const job = upgradeDatabase(row, { db, agent, containers, waitMs: 0 });
		// the new container is watched for three seconds
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		return { job, calls, dumps: listDumps(row.id, 10, db) };
	}

	it('dumps first, then recreates the container and waits for it', async () => {
		const { job, calls, dumps } = await upgrade({ imageUpdate: true });
		expect(job.status).toBe('ok');
		expect(dumps[0].status).toBe('ok');
		// the new container is looked at several times before the old one goes
		const steps = calls.filter((c, i) => c !== 'fs.mkdir' && c !== calls[i - 1]);
		expect(steps).toEqual([
			'docker.image.pull',
			'docker.exec',
			'docker.container.inspect',
			'docker.image.config',
			'docker.container.rename',
			'stop',
			'docker.container.create',
			'docker.container.inspect',
			'remove',
			'docker.container.inspect'
		]);
	});
	it('touches nothing when the image is current or the dump fails', async () => {
		const current = await upgrade({ imageUpdate: false });
		expect(current.job.result).toEqual({ ok: true, changed: false });
		expect(current.calls).toEqual(['docker.image.pull']);
		const failed = await upgrade({ imageUpdate: true, dumpExit: 1 });
		expect(failed.job.status).toBe('failed');
		expect(failed.calls).not.toContain('remove');
	});
	it('names the dump when the new version does not answer', async () => {
		const { job, dumps } = await upgrade({ imageUpdate: true, health: 'starting' });
		expect(job.error).toContain(dumps[0].path);
	});
});

describe('uploaded dumps', () => {
	it('accepts only the engine extensions and names the file under the dumps dir', () => {
		expect(uploadExtension('postgres', 'Backup.SQL.GZ')).toBe('sql.gz');
		expect(uploadExtension('postgres', 'x.dump')).toBe('dump');
		expect(uploadExtension('mariadb', 'x.dump')).toBeNull();
		expect(uploadExtension('redis', 'dump.rdb')).toBe('rdb');
	});

	it('regression: redis and valkey dumps come from SAVE + the data file, never the --rdb stream', () => {
		// `--rdb -` ends in a 40-byte EOF marker the server rejects with a CRC error on restore
		for (const engine of ['redis', 'valkey'] as const) {
			const d = engineOf({ engine }).dump(
				{ dbName: null, dbUser: null },
				{ password: 'pw', rootPassword: null }
			);
			expect(d.cmd.slice(0, 2)).toEqual(['sh', '-c']);
			expect(d.cmd[2]).toContain('SAVE');
			expect(d.cmd[2]).toContain('cat /data/dump.rdb');
			expect(d.cmd[2]).not.toContain('--rdb');
			expect(d.env).toEqual(['REDISCLI_AUTH=pw']);
		}
	});
	it('restores an RDB by cutting an old EOF marker, dropping the AOF and starting without it', () => {
		const script = rdbRestoreScript('/data');
		expect(script).toContain("grep -qxE '[0-9a-f]{40}'");
		expect(script).toContain('- 40))');
		// regression: the Alpine images know neither, so a restore ended there
		expect(script).not.toMatch(/--reference|head -c -/);
		expect(script).toContain('rm -rf /data/appendonlydir /data/appendonly.aof*');
		expect(script).toContain('mv /data/dump.rdb.restore /data/dump.rdb');
		const row = { engine: 'redis', dbName: null, dbUser: null } as const;
		const secrets = { password: 'pw', rootPassword: null };
		expect(engineOf(row).container(row, secrets, { appendonly: false }).cmd?.[2]).toContain(
			'--appendonly no'
		);
		expect(engineOf(row).load(row, secrets)).toBeNull();
	});
});

describe('database settings patch', () => {
	const row = {
		id: 'shop',
		name: 'Shop',
		engine: 'postgres' as const,
		image: 'postgres:18',
		containerName: 'atc-db-shop',
		volume: 'atc-db-shop-data',
		port: 5433,
		dbName: 'shop',
		dbUser: 'shop',
		passwordEnc: 'x',
		rootPasswordEnc: null,
		pending: null,
		memoryMb: null,
		replicaSet: false,
		made: true,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z'
	};
	it('tells a label-only change from one that rebuilds the container', () => {
		const label = applyPatch(row, { name: 'Store', expose: true }, [5433]);
		expect(label).toMatchObject({ renames: false, rebuild: false });
		expect(label.next.name).toBe('Store');
		const closed = applyPatch(row, { name: 'Shop', expose: false }, [5433]);
		expect(closed).toMatchObject({ renames: false, rebuild: true });
		expect(closed.next.port).toBeNull();
		const reopened = applyPatch({ ...row, port: null }, { name: 'Shop', expose: true }, [5433]);
		expect(reopened.next.port).not.toBeNull();
		expect(reopened.next.port).not.toBe(5433);
		const renamed = applyPatch(row, { name: 'Shop', dbUser: 'owner', expose: true }, [5433]);
		expect(renamed).toMatchObject({ renames: true, rebuild: true });
		expect(renamed.next.dbUser).toBe('owner');
	});
	it('makes a new MongoDB a replica set of one and leaves an older one as it is', () => {
		const old = { ...row, engine: 'mongodb' as const };
		// a change that says nothing of it does not turn it on: the apps' addresses would break
		expect(applyPatch(old, { name: 'Store', expose: true }, []).rebuild).toBe(false);
		const turned = applyPatch(old, { name: 'Shop', expose: true, replicaSet: true }, []);
		expect(turned).toMatchObject({ renames: false, rebuild: true });
		const of = (r: Parameters<typeof applyPatch>[0]) =>
			engineOf(r).container(r, { password: 'x', rootPassword: null });
		expect(of(old).cmd).toBeUndefined();
		expect(of(turned.next).cmd?.at(-1)).toContain('--replSet rs0');
		// healthy only once it takes writes
		expect(of(turned.next).healthcheck.test.at(-1)).toContain('/data/configdb/ready');
		expect(of(old).healthcheck.test.at(-1)).not.toContain('ready');
		const made = createDatabase(
			databaseInput.parse({ name: 'Docs', engine: 'mongodb', expose: false }),
			testDb()
		);
		expect(made.replicaSet).toBe(true);
	});
	it('sets the new password as the user itself on postgres, as root on mariadb, and not at all on redis', () => {
		const pg = engineOf(row).setPassword(row, { password: 'old', rootPassword: null }, 'new');
		expect(pg).toHaveLength(1);
		expect(pg[0]?.cmd.at(-1)).toBe(`ALTER ROLE "shop" PASSWORD 'new'`);
		expect(pg[0]?.env).toEqual(['PGPASSWORD=old']);
		const maria = engineOf({ engine: 'mariadb' }).setPassword(
			{ dbName: 'app', dbUser: 'app' },
			{ password: 'old', rootPassword: 'root' },
			'new'
		);
		expect(maria[0]?.cmd.at(-1)).toBe(`ALTER USER 'app'@'%' IDENTIFIED BY 'new'`);
		expect(maria[0]?.env).toEqual(['MYSQL_PWD=root']);
		expect(
			engineOf({ engine: 'redis' }).setPassword(
				{ dbName: null, dbUser: null },
				{ password: 'old', rootPassword: null },
				'new'
			)
		).toEqual([]);
	});
	it('renames the postgres role through a temporary superuser and the database after it', () => {
		const steps = engineOf(row).rename(
			row,
			{ dbName: 'store', dbUser: 'owner' },
			{ password: 'pw', rootPassword: null },
			'tmp'
		);
		expect(steps.map((s) => s.label)).toEqual([
			'create temporary role',
			'rename role shop → owner',
			'drop temporary role',
			'disconnect sessions of shop',
			'rename database shop → store'
		]);
		expect(steps[1].cmd.join(' ')).toContain('ALTER ROLE "shop" RENAME TO "owner"');
		expect(steps[1].env).toEqual(['PGPASSWORD=tmp']);
		expect(steps[4].cmd.join(' ')).toContain('ALTER DATABASE "shop" RENAME TO "store"');
		expect(steps[4].cmd).toContain('owner');
		// regression: a second try stopped at the role the first had left and at the user
		// that was renamed already. Every step can be run again.
		expect(steps[0].cmd.join(' ')).toContain('DROP ROLE IF EXISTS atc_rename');
		expect(steps[0].cmd).toContain('shop');
		expect(steps[0].or?.cmd).toContain('owner');
		expect(steps[1].cmd.join(' ')).toContain(
			"IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shop')"
		);
		expect(steps[2].cmd).toContain('DROP ROLE IF EXISTS atc_rename');
		expect(steps[4].cmd.join(' ')).toContain(
			"IF EXISTS (SELECT 1 FROM pg_database WHERE datname = 'shop')"
		);
		const maria = engineOf({ engine: 'mariadb' }).rename(
			{ dbName: 'app', dbUser: 'app' },
			{ dbName: 'app', dbUser: 'owner' },
			{ password: 'pw', rootPassword: 'root' },
			'tmp'
		);
		expect(maria).toHaveLength(1);
		expect(maria[0].cmd.join(' ')).toContain("RENAME USER 'app'@'%' TO 'owner'@'%'");
		expect(maria[0].cmd.join(' ')).toContain("WHERE User='app' AND Host='%'");
		expect(maria[0].env).toEqual(['MYSQL_PWD=root']);
	});
});

// regression: a backup copied a database in the middle of a load
describe('a backup of a database that is being changed', () => {
	const never = new AbortController().signal;
	it('waits, runs beside a dump, and gives up in the end', async () => {
		const release = claimDatabase('shop', 'alone');
		const copy = vi.fn(() => Promise.resolve('copied'));
		const waits = shareDatabase('shop', never, copy, { stepMs: 1 });
		await settledNow();
		expect(copy).not.toHaveBeenCalled();
		await expect(shareDatabase('shop', never, copy, { waitMs: 0 })).rejects.toThrow(
			DatabaseBusyError
		);
		release();
		expect(await waits).toBe('copied');
		const dump = claimDatabase('shop', 'shared');
		await shareDatabase('shop', never, () => {
			expect(() => claimDatabase('shop', 'alone')).toThrow(DatabaseBusyError);
			return Promise.resolve();
		});
		dump();
		claimDatabase('shop', 'alone')();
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

// regression: a dump could only overwrite the database it came from
describe('restoring into a new database', () => {
	afterEach(resetJobs);

	it('builds one like the source, loads the dump there and leaves the source alone', async () => {
		const db = testDb();
		const source = createDatabase(
			{ name: 'Shop', engine: 'mariadb', dbName: 'shop', dbUser: 'shop_user', expose: true },
			db
		);
		const touched: { op: string; target: string }[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: { id?: string; name?: string; cmd?: string[] }) => {
				touched.push({ op, target: params.id ?? params.name ?? '' });
				if (op === 'docker.exec') return Promise.resolve({ ok: true, exitCode: 0, bytes: 1 });
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op === 'docker.container.inspect') return Promise.resolve({ health: 'healthy' });
				return Promise.resolve({ ok: true, id: 'c1' });
			})
		} as never;
		const dump = {
			id: 1,
			databaseId: source.id,
			path: '/var/lib/x/dumps/shop/1.sql',
			size: 5,
			status: 'ok' as const,
			error: null,
			createdAt: '',
			finishedAt: null
		};
		const { row, job } = restoreToNewDatabase(source, dump, 'Shop kopya', { agent, db, waitMs: 0 });
		for (let i = 0; i < 50 && getJob(job.id)?.status === 'running'; i++)
			await new Promise((r) => setTimeout(r, 10));
		expect(getJob(job.id)?.status).toBe('ok');
		expect(row.id).not.toBe(source.id);
		// the dump names its inner database, so the copy keeps it; everything outside is its own
		expect(row).toMatchObject({ dbName: 'shop', dbUser: 'shop_user', image: source.image });
		expect(row.port).not.toBe(source.port);
		expect(row.volume).not.toBe(source.volume);
		expect(row.passwordEnc).not.toBe(source.passwordEnc);
		expect(touched.filter((t) => t.op === 'docker.exec')).toEqual([
			{ op: 'docker.exec', target: row.containerName }
		]);
		expect(touched.some((t) => t.target === source.containerName)).toBe(false);
	});
});

describe('where PostgreSQL keeps its data', { timeout: 20_000 }, () => {
	const of = (major: number) => [
		`PG_MAJOR=${major}`,
		`PGDATA=/var/lib/postgresql/${major < 18 ? 'data' : `${major}/docker`}`
	];
	afterEach(resetJobs);

	it('is the folder of the image, which moved with version 18', () => {
		expect(dataPathOf('postgres', of(16))).toBe('/var/lib/postgresql/data');
		expect(dataPathOf('postgres', of(18))).toBe('/var/lib/postgresql');
		expect(dataPathOf('postgres', [])).toBe('/var/lib/postgresql');
		expect(dataPathOf('mariadb', of(16))).toBe('/var/lib/mysql');
	});

	async function update(
		image: string[],
		o: { refuse?: boolean; runs?: string; tagged?: string } = {}
	) {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: { op: string; params: Record<string, unknown> }[] = [];
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				calls.push({ op, params });
				if (op === 'docker.image.config') return Promise.resolve({ env: image, id: o.tagged });
				if (op === 'docker.container.inspect')
					return Promise.resolve({
						state: 'running',
						imageId: o.runs,
						imageEnv: of(16),
						mounts: [
							{ type: 'volume', source: row.volume, destination: '/var/lib/postgresql' },
							{ type: 'volume', source: ANONYMOUS, destination: '/var/lib/postgresql/data' }
						]
					});
				if (op === 'docker.container.create' && o.refuse)
					return Promise.reject(new Error('port is already allocated'));
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const patch = { name: 'Shop', expose: false };
		const job = updateDatabase(row, patch, { db, agent });
		// the new container is watched for three seconds
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		return { job, calls, volume: getDatabase(row.id, db)!.volume, row };
	}
	const ANONYMOUS = 'a'.repeat(64);

	// regression: the volume of a 16 was mounted one folder too high, its data went into an
	// unnamed volume, and changing a setting started the database empty
	it('stays with the data of an older version when the container is replaced', async () => {
		const { job, calls, volume } = await update(of(16));
		expect(job.error).toBeNull();
		expect(calls.find((c) => c.op === 'docker.container.create')!.params.volumes).toEqual([
			{ name: ANONYMOUS, path: '/var/lib/postgresql/data' }
		]);
		expect(volume).toBe(ANONYMOUS);
	});
	// regression: made again from the tag, a database started on whatever image the tag had
	// come to name, without a dump
	it('is made again from the image it runs, not from the one its tag names by now', async () => {
		const moved = await update(of(16), { runs: 'sha256:old', tagged: 'sha256:new' });
		expect(moved.job.error).toBeNull();
		const made = moved.calls.find((c) => c.op === 'docker.container.create')!.params;
		expect(made.image).toBe('sha256:old');
		// the name stays known: the list shows it, and its newer copy as an update
		expect(made.labels).toMatchObject({ 'atc.image': moved.row.image, 'atc.database': 'shop' });
		expect(moved.job.lines.join('\n')).toContain('the one in use stays');
		resetJobs();
		const same = await update(of(16), { runs: 'sha256:old', tagged: 'sha256:old' });
		const again = same.calls.find((c) => c.op === 'docker.container.create')!.params;
		expect(again.image).toBe(same.row.image);
		expect(again.labels).not.toHaveProperty('atc.image');
	});
	it('touches nothing when the image is of another major version', async () => {
		const { job, calls } = await update(of(18));
		expect(job.status).toBe('failed');
		expect(job.error).toContain('18');
		expect(calls.map((c) => c.op)).toEqual(['docker.container.inspect', 'docker.image.config']);
	});
	it('runs the old container again when the new one cannot be created', async () => {
		const { job, calls, row } = await update(of(16), { refuse: true });
		expect(job.error).toContain('already allocated');
		const last = calls.slice(-2);
		expect(last[0]).toMatchObject({
			op: 'docker.container.rename',
			params: { name: row.containerName }
		});
		expect(last[1].params).toMatchObject({ id: row.containerName, action: 'start' });
	});
});

// regression: the names and the password changed on the server first and in the record after;
// a failure between the two left the record with what the server no longer took, a temporary
// superuser behind, and a second try that could not sign in
describe('a change of names or of the password that is cut', () => {
	/** A PostgreSQL that keeps what the commands do to it; the `fail`-th command is refused. */
	function server(row: { dbUser: string | null; dbName: string | null }, password: string) {
		const state = { user: row.dbUser!, name: row.dbName!, password, temp: false, runs: 0 };
		const control = { fail: 0, after: false, state: 'exited' };
		/** The sign-in an app would make; the rest is a step of the change. */
		const signsIn = (cmd: string[]) => cmd[3] === 'test';
		const arg = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];
		const exec = (cmd: string[], env: string[]): number => {
			const sql = cmd.filter((_, i) => cmd[i - 1] === '-c' || cmd[i - 1] === '-tAc').join('; ');
			const as = arg(cmd, '-U');
			const given = env.find((e) => e.startsWith('PGPASSWORD='))?.slice(11);
			// over TCP the password counts; on the local socket any role that exists gets in
			if (signsIn(cmd))
				return cmd[4] === state.user && cmd[5] === state.name && given === state.password ? 0 : 2;
			if (as !== state.user && !(as === 'atc_rename' && state.temp)) return 2;
			if (sql.includes('CREATE ROLE atc_rename')) state.temp = true;
			const role = /rolname = '(\w+)'\) THEN ALTER ROLE "\w+" RENAME TO "(\w+)"/.exec(sql);
			if (role && state.user === role[1]) state.user = role[2];
			const base = /datname = '(\w+)'\) THEN ALTER DATABASE "\w+" RENAME TO "(\w+)"/.exec(sql);
			if (base && state.name === base[1]) state.name = base[2];
			if (/^DROP ROLE IF EXISTS atc_rename$/.test(sql)) state.temp = false;
			const pw = /ALTER ROLE "\w+" PASSWORD '([^']+)'/.exec(sql);
			if (pw) state.password = pw[1];
			return 0;
		};
		const agent = {
			call: (op: string, params: { cmd: string[]; env: string[] }) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				// a container that ended with success is not watched for three seconds
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: control.state, exitCode: 0, imageEnv: env, mounts: [] });
				if (op !== 'docker.exec') return Promise.resolve({ id: 'x' });
				// asking whether a sign-in works is no step of the change
				if (!signsIn(params.cmd) && ++state.runs === control.fail) {
					// refused, or done and the answer lost (the command ran out of time)
					if (control.after) exec(params.cmd, params.env);
					return control.after
						? Promise.reject(new Error('timed out'))
						: Promise.resolve({ exitCode: 1 });
				}
				return Promise.resolve({ exitCode: exec(params.cmd, params.env) });
			}
		} as never;
		return { state, control, agent };
	}
	const done = (job: { status: string }) =>
		vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });

	it('whichever step of a rename fails, the record says what the server has and a second try works', async () => {
		for (const after of [false, true])
			for (let fail = 1; fail <= 5; fail++) {
				const db = testDb();
				const row = createDatabase(
					databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
					db
				);
				const pg = server(row, secretsOf(row).password);
				Object.assign(pg.control, { fail, after });
				const patch = { name: 'Shop', dbName: 'store', dbUser: 'owner', expose: false };
				const first = updateDatabase(row, patch, { db, agent: pg.agent });
				await done(first);
				const where = `step ${fail}${after ? ', answer lost' : ''}`;
				expect(first.status, where).toBe('failed');
				const now = getDatabase(row.id, db)!;
				expect([now.dbUser, now.dbName], where).toEqual([pg.state.user, pg.state.name]);
				expect(now.pending, where).toBeNull();
				expect(pg.state.temp, where).toBe(false);
				resetJobs();

				pg.control.fail = 0;
				const second = updateDatabase(now, patch, { db, agent: pg.agent });
				await done(second);
				expect(second.error, where).toBeNull();
				expect(pg.state, where).toMatchObject({ user: 'owner', name: 'store', temp: false });
				expect(getDatabase(row.id, db), where).toMatchObject({
					dbUser: 'owner',
					dbName: 'store',
					pending: null
				});
				resetJobs();
			}
	});

	it('a new password is in the record before the database has it, and the one that works stays', async () => {
		for (const after of [false, true]) {
			const db = testDb();
			const row = createDatabase(
				databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
				db
			);
			const old = secretsOf(row).password;
			const pg = server(row, old);
			// a stopped one is refused before anything: nothing could tell which password it has
			const stopped = rotatePassword(row, { db, agent: pg.agent });
			await done(stopped);
			expect(stopped.error).toContain(m.db_error_password_stopped());
			expect(pg.state.runs).toBe(0);
			expect(getDatabase(row.id, db)!.pending).toBeNull();
			resetJobs();
			Object.assign(pg.control, { fail: 1, after, state: 'running' });
			const job = rotatePassword(row, { db, agent: pg.agent });
			await done(job);
			expect(job.status).toBe('failed');
			const now = getDatabase(row.id, db)!;
			// refused: the old one; done with the answer lost: the new one, which nobody else knew
			expect(secretsOf(now).password).toBe(pg.state.password);
			expect(pg.state.password === old).toBe(!after);
			expect(now.pending).toBeNull();
			resetJobs();
		}
	});

	it('the start of the panel settles a change its end had cut', async () => {
		const db = testDb();
		const row = createDatabase(
			databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
			db
		);
		const pg = server(row, secretsOf(row).password);
		// the panel ended right after the database took the new password: the record still has the
		// old one, and the new one only as what the change was turning it into
		pg.state.password = 'the-new-one';
		const cut = { pending: JSON.stringify({ passwordEnc: encryptSecret('the-new-one') }) };
		db.update(databaseTable).set(cut).run();
		expect(secretsOf(getDatabase(row.id, db)!).password).not.toBe(pg.state.password);
		expect(await settlePendingDatabases({ db, agent: pg.agent })).toBe(1);
		const now = getDatabase(row.id, db)!;
		expect(secretsOf(now).password).toBe(pg.state.password);
		expect(now.pending).toBeNull();
		// a database that answers to neither keeps the question open
		db.update(databaseTable).set({ pending: cut.pending }).run();
		pg.state.user = 'somebody_else';
		expect(await settlePendingDatabases({ db, agent: pg.agent })).toBe(0);
		expect(getDatabase(row.id, db)!.pending).toBe(cut.pending);
		// regression: it was asked again at the panel's next start only. Started by
		// hand it answers after a while
		setTimeout(() => (pg.state.user = row.dbUser!), 30);
		await settleOnceUp(row.id, { db, agent: pg.agent, pauseMs: 10, tries: 100 });
		expect(getDatabase(row.id, db)!.pending).toBeNull();
		expect(secretsOf(getDatabase(row.id, db)!).password).toBe(pg.state.password);
	});
});

// regression: the port came from the panel's own records alone
describe('the port of a database', () => {
	it('skips the ports something else on the server listens on', async () => {
		const db = testDb();
		const listening = (port: number) => Promise.resolve(port === 5000 || port === 5001);
		const busy = await busyDbPorts([], listening);
		expect(busy).toEqual([5000, 5001]);
		const first = createDatabase(
			databaseInput.parse({ name: 'One', engine: 'postgres' }),
			db,
			busy
		);
		expect(first.port).toBe(5002);
		// with 5002 recorded the look goes on from there
		expect(await busyDbPorts([5002], (p) => Promise.resolve(p <= 5001))).toEqual([5000, 5001]);
		expect(await busyDbPorts([5002], () => Promise.resolve(false))).toEqual([]);
	});

	it("is the record's from the start of the change that gives it, and is given back when that fails", async () => {
		const db = testDb();
		const hidden = createDatabase(
			databaseInput.parse({ name: 'Hidden', engine: 'postgres', expose: false }),
			db
		);
		let refuse = true;
		const agent = {
			call: (op: string) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'exited', exitCode: 0, imageEnv: env, mounts: [] });
				if (op === 'docker.container.create' && refuse)
					return Promise.reject(new Error('port is already allocated'));
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const patch = { name: 'Hidden', expose: true };
		const job = updateDatabase(hidden, patch, { db, agent, busy: [5000] });
		// at once, before the job has done anything: a database made now gets another port
		expect(getDatabase(hidden.id, db)!.port).toBe(5001);
		const other = createDatabase(
			databaseInput.parse({ name: 'Other', engine: 'postgres' }),
			db,
			[5000]
		);
		expect(other.port).toBe(5002);
		await vi.waitFor(() => expect(job.status).toBe('failed'), { timeout: 10_000 });
		expect(getDatabase(hidden.id, db)!.port).toBeNull();
		resetJobs();
		refuse = false;
		const again = updateDatabase(getDatabase(hidden.id, db)!, patch, { db, agent, busy: [5000] });
		await vi.waitFor(() => expect(again.status).toBe('ok'), { timeout: 10_000 });
		expect(getDatabase(hidden.id, db)!.port).toBe(5001);
	});

	it("a new database whose port is somebody else's after all is made on the next one", async () => {
		const db = testDb();
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		expect(row.port).toBe(5000);
		const ports: unknown[] = [];
		const agent = {
			call: (op: string, params: { ports?: { host: number }[] }) => {
				if (op === 'docker.image.config')
					return Promise.resolve({ env: ['PG_MAJOR=18', 'PGDATA=/var/lib/postgresql/18/docker'] });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'running', health: 'healthy' });
				if (op === 'docker.volumes') return Promise.resolve({ volumes: [] });
				if (op !== 'docker.container.create') return Promise.resolve({ id: 'x' });
				ports.push(params.ports?.[0]?.host);
				return ports.length === 1
					? Promise.reject(new Error('Bind for 127.0.0.1:5000 failed: port is already allocated'))
					: Promise.resolve({ id: 'c1' });
			}
		} as never;
		const job = provisionDatabase(row, { db, agent, pulled: true, waitMs: 1 });
		await vi.waitFor(() => expect(job.status).not.toBe('running'), { timeout: 10_000 });
		expect(job.error).toBeNull();
		// the next one nothing on this machine listens on
		expect(ports).toEqual([5000, expect.any(Number)]);
		expect(ports[1]).toBeGreaterThan(5000);
		expect(getDatabase(row.id, db)!.port).toBe(ports[1]);
		expect(job.lines.join('\n')).toContain('port 5000 is in use');
	});
});

// regression: a container made by hand could be given a memory limit, the panel's own
// databases could not, and a key/value store had no mark below it
describe('the memory limit of a database', () => {
	const limited = { engine: 'valkey', dbName: null, dbUser: null, memoryMb: 512 } as const;
	it('is asked of the container, and a key/value store stops taking writes below it', async () => {
		expect(
			engineOf(limited).container(limited, { password: 'x', rootPassword: null }).cmd?.[2]
		).toContain('--maxmemory 384mb --maxmemory-policy noeviction <<EOF');
		// one without a limit is made as before
		const free = engineOf(limited).container(
			{ ...limited, memoryMb: null },
			{ password: 'x', rootPassword: null }
		);
		expect(free.cmd?.[2]).not.toContain('--maxmemory');

		const db = testDb();
		const row = createDatabase(
			databaseInput.parse({ name: 'Shop', engine: 'postgres', expose: false }),
			db
		);
		expect(row.memoryMb).toBeNull();
		const made: Record<string, unknown>[] = [];
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				const env = ['PG_MAJOR=16', 'PGDATA=/var/lib/postgresql/data'];
				if (op === 'docker.image.config') return Promise.resolve({ env });
				if (op === 'docker.container.inspect')
					return Promise.resolve({ state: 'exited', exitCode: 0, imageEnv: env, mounts: [] });
				if (op === 'docker.container.create') made.push(params);
				return Promise.resolve({ id: 'x' });
			}
		} as never;
		const run = async (patch: Parameters<typeof updateDatabase>[1]) => {
			const job = updateDatabase(getDatabase(row.id, db)!, patch, { db, agent });
			await vi.waitFor(() => expect(job.status).toBe('ok'), { timeout: 10_000 });
			resetJobs();
		};
		// a limit is a reason to make the container again, and is kept in the record
		expect(applyPatch(row, { name: 'Shop', expose: false, memoryMb: 512 }, []).rebuild).toBe(true);
		await run({ name: 'Shop', expose: false, memoryMb: 512 });
		expect(made.at(-1)).toMatchObject({ memoryBytes: 512 * 1024 ** 2 });
		expect(getDatabase(row.id, db)!.memoryMb).toBe(512);
		// a later change of something else keeps it
		await run({ name: 'Shop', expose: true });
		expect(made.at(-1)).toMatchObject({ memoryBytes: 512 * 1024 ** 2 });
		// and it can be taken off again
		await run({ name: 'Shop', expose: true, memoryMb: null });
		expect(made.at(-1)).not.toHaveProperty('memoryBytes');
		expect(getDatabase(row.id, db)!.memoryMb).toBeNull();
	});

	it('is offered from the memory of the server', () => {
		expect(suggestedDbMemoryMb(1024 ** 3)).toBe(256);
		expect(suggestedDbMemoryMb(8 * 1024 ** 3)).toBe(2048);
		expect(suggestedDbMemoryMb(7.7 * 1024 ** 3)).toBe(2048);
		expect(suggestedDbMemoryMb(64 * 1024 ** 3)).toBe(16384);
	});
});

// regression: a MariaDB called "MySQL" got the server's own schema as the app's database
describe('names the database server keeps for itself', () => {
	it('are refused when they are typed, and get an ending when they come from the label', () => {
		const typed = (engine: string, over: object) =>
			databaseInput.safeParse({ name: 'x', engine, ...over }).success;
		expect(typed('mariadb', { dbName: 'mysql' })).toBe(false);
		expect(typed('mariadb', { dbUser: 'root' })).toBe(false);
		expect(typed('postgres', { dbUser: 'pg_admin' })).toBe(false);
		expect(typed('postgres', { dbName: 'template1' })).toBe(false);
		expect(typed('postgres', { dbName: 'mysql', dbUser: 'root' })).toBe(true);
		const db = testDb();
		const made = createDatabase(databaseInput.parse({ name: 'MySQL', engine: 'mariadb' }), db);
		expect(made).toMatchObject({ id: 'mysql', dbName: 'mysql_db', dbUser: 'mysql_db' });
	});
});
