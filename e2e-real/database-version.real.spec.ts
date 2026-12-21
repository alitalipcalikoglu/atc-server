// Databases on a real Docker: moving one to another version with its extra databases and accounts,
// the way back when that fails, and making a lost container again. The agent's operations run from
// this checkout in this process. Root only; everything it makes is removed at the end.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import { recoverSwaps } from '#lib/server/container-swap.js';
import { setSetting } from '#lib/server/settings.js';
import { changeVersion, finishUpgrade } from '#lib/server/database-upgrade.js';
import {
	connectionInfo,
	createDatabase,
	databaseInput,
	getDatabase,
	listDatabases,
	provisionDatabase,
	rebuildDatabase,
	secretsOf,
	type DatabaseRow
} from '#lib/server/databases.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/jobs.js';
import { checkoutAgent, docker } from './lib.js';

const ready = process.getuid?.() === 0;
if (!ready) console.warn('database-version.real: skipped, it needs root');

const PREFIX = 'atc-real-dbv';
const lines: string[] = [];
const say = (l: string) => void lines.push(l);

/** A client over TCP with the app's own login, as an app connects. */
function sql(row: DatabaseRow, text: string, container = row.containerName, db?: string): string {
	const { password } = secretsOf(row);
	const cmd =
		row.engine === 'postgres'
			? [
					'-e',
					`PGPASSWORD=${password}`,
					container,
					'psql',
					'-h',
					'127.0.0.1',
					'-v',
					'ON_ERROR_STOP=1',
					'-qtA',
					'-U',
					row.dbUser!,
					'-d',
					db ?? row.dbName!,
					'-c',
					text
				]
			: row.engine === 'mariadb'
				? [
						'-e',
						`MYSQL_PWD=${password}`,
						container,
						'mariadb',
						'-h127.0.0.1',
						`-u${row.dbUser}`,
						'-NB',
						'-e',
						text,
						row.dbName!
					]
				: [
						'-e',
						`REDISCLI_AUTH=${password}`,
						container,
						`${row.engine}-cli`,
						'--no-auth-warning',
						...text.split(' ')
					];
	return docker('exec', ...cmd).trim();
}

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
		await follow(provisionDatabase(moved, { agent }), say);
		return moved;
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

	it('moves a key/value store', async () => {
		const row = await make('valkey', '8-alpine');
		expect(sql(row, 'SET k v')).toBe('OK');
		await follow(changeVersion(row, '9-alpine', { db, agent }), say);
		const now = getDatabase(row.id, db)!;
		expect(sql(now, 'GET k')).toBe('v');
		expect(sql(now, 'CONFIG GET appendonly')).toContain('yes');
	});

	it('cleans up after a panel that stopped half way', async () => {
		const row = listDatabases(db).find((r) => r.image === 'postgres:18-alpine')!;
		docker('stop', row.containerName);
		docker('rename', row.containerName, `${row.containerName}-atc-old-17`);
		docker(
			'run',
			'-d',
			'--name',
			`${row.containerName}-atc-upgrade-from`,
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
		await expect(follow(rebuildDatabase(withPort, { agent, containers }), say)).rejects.toThrow();
		docker('rm', '-f', row.containerName);
		await follow(rebuildDatabase(withPort, { agent, containers }), say);
		expect(sql(withPort, 'select count(*) from t')).toBe('2');

		docker('rm', '-f', row.containerName);
		docker('volume', 'rm', row.volume);
		await expect(follow(rebuildDatabase(withPort, { agent, containers }), say)).rejects.toThrow(
			row.volume
		);
		docker('volume', 'create', row.volume);
		await expect(follow(rebuildDatabase(withPort, { agent, containers }), say)).rejects.toThrow(
			row.volume
		);
		expect(names().join()).not.toContain(row.containerName);
	});
});
