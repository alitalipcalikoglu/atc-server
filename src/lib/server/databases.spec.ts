import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ops, type OpName } from '#lib/shared/agent/ops.js';
import { dataPathOf } from '#lib/databases.js';
import { createDb, runMigrations } from './db/index.js';
import {
	allocateDbPort,
	connectionInfo,
	containerSpec,
	createDatabase,
	databaseInput,
	dumpCommand,
	dumpDatabase,
	getDump,
	pruneAutoDumps,
	listDumps,
	provisionDatabase,
	upgradeDatabase,
	updateDatabase,
	getDatabase,
	PG_DUMP,
	PG_LOAD,
	restoreCommand,
	secretsOf,
	uploadExtension,
	applyPatch,
	renameCommands,
	passwordCommands,
	rdbRestoreScript,
	restoreToNewDatabase
} from './databases.js';
import { getJob, resetJobs } from './jobs.js';

describe('managed databases', () => {
	afterEach(() => {
		resetJobs();
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('creates rows with generated credentials, slugs and loopback ports', () => {
		const db = createDb(':memory:');
		runMigrations(db);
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
			containerSpec({ engine: 'postgres', dbName: 'shop', dbUser: 'shop' }, secrets).env
		).toMatchObject({ POSTGRES_PASSWORD: 'pw', POSTGRES_USER: 'shop', POSTGRES_DB: 'shop' });
		// the health check targets the database: without -d pg_isready logs a FATAL every interval
		expect(
			containerSpec({ engine: 'postgres', dbName: 'shop', dbUser: 'fatality' }, secrets).healthcheck
				.test
		).toEqual(['pg_isready', '-h', '127.0.0.1', '-U', 'fatality', '-d', 'shop']);
		expect(
			containerSpec({ engine: 'mariadb', dbName: 'shop', dbUser: 'shop' }, secrets).env
				.MARIADB_ROOT_PASSWORD
		).toBe('root');
		const redis = containerSpec({ engine: 'redis', dbName: null, dbUser: null }, secrets);
		expect(redis.cmd).toEqual(['redis-server', '--requirepass', 'pw', '--appendonly', 'yes']);
		expect(dumpCommand({ engine: 'postgres', dbName: 'shop', dbUser: 'shop' }, secrets)).toEqual({
			cmd: ['sh', '-c', PG_DUMP, 'dump', 'shop', 'shop'],
			env: ['PGPASSWORD=pw'],
			ext: 'dump'
		});
		expect(dumpCommand({ engine: 'mariadb', dbName: 'shop', dbUser: 'shop' }, secrets).env).toEqual(
			['MYSQL_PWD=root']
		);
		expect(restoreCommand({ engine: 'valkey', dbName: null, dbUser: null }, secrets)).toBeNull();
		expect(
			restoreCommand({ engine: 'postgres', dbName: 'shop', dbUser: 'app' }, secrets)?.cmd
		).toEqual(['sh', '-c', PG_LOAD, 'load', 'app', 'shop']);
	});

	// regression: a plain SQL dump was handed to pg_restore, which only reads its own format
	it('loads a PostgreSQL dump by what is in it', () => {
		const dir = mkdtempSync(join(tmpdir(), 'pg-load-'));
		for (const tool of ['pg_restore', 'psql'])
			writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool} $*"\nexec cat >"${dir}/in"\n`, {
				mode: 0o755
			});
		const load = (input: string | Buffer) => {
			const r = spawnSync('sh', ['-c', PG_LOAD, 'load', 'app', 'shop'], {
				input,
				env: { PATH: `${dir}:/usr/bin:/bin` },
				encoding: 'utf8'
			});
			expect(r.stderr).toBe('');
			return readFileSync(join(dir, 'in'));
		};
		const own = Buffer.concat([Buffer.from('PGDMP\x01'), Buffer.from([0, 255, 10, 0, 37])]);
		expect(load(own)).toEqual(own);
		const rows = 'COPY public.t (s) FROM stdin;\nALTER TABLE a OWNER TO b;\n100%\\n\n\\.\n';
		expect(load(`--\n${rows}ALTER TABLE public.t OWNER TO stranger;\nSELECT 1;\n`).toString()).toBe(
			`--\n${rows}SELECT 1;\n`
		);
		expect(load('').toString()).toBe('');
	});

	it('describes connections for docker and host apps', () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const pg = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const info = connectionInfo(pg, { password: 'p@ss' });
		expect(info.urlDocker).toBe('postgresql://shop:p%40ss@atc-db-shop:5432/shop');
		expect(info.urlHost).toBe('postgresql://shop:p%40ss@127.0.0.1:5000/shop');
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
		const db = createDb(':memory:');
		runMigrations(db);
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: string[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: unknown) => {
				calls.push(op);
				// what the real agent would refuse must not pass here either
				ops[op].params.parse(params);
				if (op === 'docker.container.create') return Promise.resolve({ ok: true, id: 'abc' });
				if (op === 'docker.exec') return Promise.resolve({ ok: true, exitCode: 0, bytes: 777 });
				// still setting itself up at the first look
				if (op === 'docker.container.inspect')
					return Promise.resolve({ health: calls.at(-2) === op ? 'healthy' : 'starting' });
				return Promise.resolve({ ok: true });
			})
		} as never;
		const job = provisionDatabase(row, { agent, waitMs: 0 });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('ok'));
		expect(calls).toEqual([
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

	// audit 2026-12-23: a dump before every deploy and nothing that ever removed one; an app
	// deployed often filled the disk with dumps of its database
	it('keeps the newest few of the dumps the panel takes by itself, and all of the admin', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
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
		const db = createDb(':memory:');
		runMigrations(db);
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
			const d = dumpCommand(
				{ engine, dbName: null, dbUser: null },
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
		expect(containerSpec(row, secrets).cmd).toEqual([
			'redis-server',
			'--requirepass',
			'pw',
			'--appendonly',
			'yes'
		]);
		expect(containerSpec(row, secrets, { appendonly: false }).cmd?.slice(-2)).toEqual([
			'--appendonly',
			'no'
		]);
		expect(restoreCommand(row, secrets)).toBeNull();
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
	it('sets the new password as the user itself on postgres, as root on mariadb, and not at all on redis', () => {
		const pg = passwordCommands(row, { password: 'old', rootPassword: null }, 'new');
		expect(pg).toHaveLength(1);
		expect(pg[0]?.cmd.at(-1)).toBe(`ALTER ROLE "shop" PASSWORD 'new'`);
		expect(pg[0]?.env).toEqual(['PGPASSWORD=old']);
		const maria = passwordCommands(
			{ engine: 'mariadb', dbUser: 'app' },
			{ password: 'old', rootPassword: 'root' },
			'new'
		);
		expect(maria[0]?.cmd.at(-1)).toBe(`ALTER USER 'app'@'%' IDENTIFIED BY 'new'`);
		expect(maria[0]?.env).toEqual(['MYSQL_PWD=root']);
		expect(
			passwordCommands(
				{ engine: 'redis', dbUser: null },
				{ password: 'old', rootPassword: null },
				'new'
			)
		).toEqual([]);
	});
	it('renames the postgres role through a temporary superuser and the database after it', () => {
		const steps = renameCommands(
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
		expect(steps[1].cmd).toContain('ALTER ROLE "shop" RENAME TO "owner"');
		expect(steps[1].env).toEqual(['PGPASSWORD=tmp']);
		expect(steps[4].cmd).toContain('ALTER DATABASE "shop" RENAME TO "store"');
		expect(steps[4].cmd).toContain('owner');
		const maria = renameCommands(
			{ engine: 'mariadb', dbName: 'app', dbUser: 'app' },
			{ dbName: 'app', dbUser: 'owner' },
			{ password: 'pw', rootPassword: 'root' },
			'tmp'
		);
		expect(maria).toHaveLength(1);
		expect(maria[0].cmd).toContain("RENAME USER 'app'@'%' TO 'owner'@'%'");
		expect(maria[0].env).toEqual(['MYSQL_PWD=root']);
	});
});

// regression (user report): the connection screen had no way to check that the details work
describe('connection test', () => {
	it('signs in over TCP as the app user, with the password only in the environment', async () => {
		const { connectionTestCommand } = await import('./databases.js');
		for (const engine of ['postgres', 'mariadb', 'redis', 'valkey'] as const) {
			const { cmd, env } = connectionTestCommand(
				{ engine, dbName: 'shop', dbUser: 'shop' },
				{ password: 's3cret-pw' }
			);
			expect(cmd.join(' ')).not.toContain('s3cret-pw');
			expect(cmd.join(' ')).toContain('127.0.0.1');
			expect(env.join(' ')).toContain('s3cret-pw');
		}
		expect(
			connectionTestCommand(
				{ engine: 'postgres', dbName: 'shop', dbUser: 'shop' },
				{ password: 'x' }
			).cmd
		).toEqual(['psql', '-h', '127.0.0.1', '-U', 'shop', '-d', 'shop', '-tAc', 'select 1']);
	});

	it('tells an open loopback port from a closed one', async () => {
		const { portAnswers } = await import('./databases.js');
		const { createServer } = await import('node:net');
		const srv = createServer((s) => s.end());
		await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
		const port = (srv.address() as { port: number }).port;
		expect(await portAnswers(port)).toBe(true);
		await new Promise<void>((r) => srv.close(() => r()));
		expect(await portAnswers(port, 500)).toBe(false);
	});
});

// regression (user report): a dump could only overwrite the database it came from
describe('restoring into a new database', () => {
	afterEach(resetJobs);

	it('builds one like the source, loads the dump there and leaves the source alone', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const source = createDatabase(
			{ name: 'Shop', engine: 'mariadb', dbName: 'shop', dbUser: 'shop_user', expose: true },
			db
		);
		const touched: { op: string; target: string }[] = [];
		const agent = {
			call: vi.fn((op: OpName, params: { id?: string; name?: string; cmd?: string[] }) => {
				touched.push({ op, target: params.id ?? params.name ?? '' });
				if (op === 'docker.exec') return Promise.resolve({ ok: true, exitCode: 0, bytes: 1 });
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

	async function update(image: string[], o: { refuse?: boolean } = {}) {
		const db = createDb(':memory:');
		runMigrations(db);
		const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const calls: { op: string; params: Record<string, unknown> }[] = [];
		const agent = {
			call: (op: string, params: Record<string, unknown>) => {
				calls.push({ op, params });
				if (op === 'docker.image.config') return Promise.resolve({ env: image });
				if (op === 'docker.container.inspect')
					return Promise.resolve({
						state: 'running',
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

	// regression (audit): the volume of a 16 was mounted one folder too high, its data went into an
	// unnamed volume, and changing a setting started the database empty
	it('stays with the data of an older version when the container is replaced', async () => {
		const { job, calls, volume } = await update(of(16));
		expect(job.error).toBeNull();
		expect(calls.find((c) => c.op === 'docker.container.create')!.params.volumes).toEqual([
			{ name: ANONYMOUS, path: '/var/lib/postgresql/data' }
		]);
		expect(volume).toBe(ANONYMOUS);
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
