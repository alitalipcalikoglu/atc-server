// Panel-managed databases: one container per instance on the `atc` bridge network, data in a named
// volume, credentials generated here and kept encrypted. Host (pm2) apps reach an instance through a
// loopback port; docker apps by container name. Research and image notes: docs/research/docker.md.
import { randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { database, dbDump } from '#lib/server/db/schema.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { slugify } from '#lib/server/sites.js';
import type { AgentLike } from '#lib/server/deploy.js';
import type { OpParams } from '#lib/shared/agent/ops.js';

export type DatabaseRow = typeof database.$inferSelect;
export type DumpRow = typeof dbDump.$inferSelect;
export type Engine = DatabaseRow['engine'];

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

/** Pinned majors (never `latest`: a major jump refuses to start on the old data dir). */
export const ENGINES: Record<
	Engine,
	{
		label: string;
		image: string;
		port: number;
		dataPath: string;
		hasUsers: boolean;
		license: string;
	}
> = {
	postgres: {
		label: 'PostgreSQL 18',
		image: 'postgres:18',
		port: 5432,
		dataPath: '/var/lib/postgresql',
		hasUsers: true,
		license: 'PostgreSQL'
	},
	mariadb: {
		label: 'MariaDB LTS',
		image: 'mariadb:lts',
		port: 3306,
		dataPath: '/var/lib/mysql',
		hasUsers: true,
		license: 'GPLv2'
	},
	redis: {
		label: 'Redis 8',
		image: 'redis:8',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		license: 'AGPLv3 / RSALv2 / SSPLv1'
	},
	valkey: {
		label: 'Valkey 9',
		image: 'valkey/valkey:9',
		port: 6379,
		dataPath: '/data',
		hasUsers: false,
		license: 'BSD-3'
	}
};

export const DB_PORT_RANGE = { min: 5000, max: 5999 } as const;
export const DUMPS_DIR = () => `${config.DATA_DIR}/dumps`;
export const dumpJobKind = (id: string) => `db.dump:${id}`;
export const restoreJobKind = (id: string) => `db.restore:${id}`;
export const provisionJobKind = (id: string) => `db.provision:${id}`;

const ident = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'identifier');
export const databaseInput = z.object({
	name: z.string().trim().min(1).max(80),
	engine: z.enum(['postgres', 'mariadb', 'redis', 'valkey']),
	dbName: ident.optional().or(z.literal('').transform(() => undefined)),
	dbUser: ident.optional().or(z.literal('').transform(() => undefined)),
	/** Publish a loopback port for host apps. */
	expose: z.boolean().default(true)
});
export type DatabaseInput = z.infer<typeof databaseInput>;

export class DatabaseError extends Error {
	constructor(
		public readonly field: string,
		message: string
	) {
		super(message);
	}
}

export function generatePassword(bytes = 24): string {
	return randomBytes(bytes).toString('base64url');
}

export const containerNameFor = (id: string) => `atc-db-${id}`;
export const volumeFor = (id: string) => `atc-db-${id}-data`;

export function allocateDbPort(
	used: number[],
	range: { min: number; max: number } = DB_PORT_RANGE
): number {
	const taken = new Set(used);
	for (let p = range.min; p <= range.max; p++) if (!taken.has(p)) return p;
	throw new DatabaseError('port', 'no free port');
}

/** Container environment / command for the engine's official image (init vars apply once). */
export function containerSpec(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null }
): {
	env: Record<string, string>;
	cmd?: string[];
	healthcheck: NonNullable<OpParams<'docker.container.create'>['healthcheck']>;
} {
	switch (row.engine) {
		case 'postgres':
			return {
				env: {
					POSTGRES_PASSWORD: secrets.password,
					POSTGRES_USER: row.dbUser ?? 'postgres',
					POSTGRES_DB: row.dbName ?? row.dbUser ?? 'postgres',
					POSTGRES_INITDB_ARGS: '--data-checksums'
				},
				healthcheck: {
					test: ['pg_isready', '-U', row.dbUser ?? 'postgres'],
					intervalSec: 10,
					retries: 5
				}
			};
		case 'mariadb':
			return {
				env: {
					MARIADB_ROOT_PASSWORD: secrets.rootPassword ?? secrets.password,
					MARIADB_DATABASE: row.dbName ?? 'app',
					MARIADB_USER: row.dbUser ?? 'app',
					MARIADB_PASSWORD: secrets.password,
					MARIADB_AUTO_UPGRADE: '1'
				},
				healthcheck: {
					test: ['healthcheck.sh', '--connect', '--innodb_initialized'],
					intervalSec: 10,
					retries: 5
				}
			};
		case 'redis':
		case 'valkey': {
			const bin = row.engine === 'redis' ? 'redis' : 'valkey';
			return {
				env: {},
				cmd: [`${bin}-server`, '--requirepass', secrets.password, '--appendonly', 'yes'],
				healthcheck: {
					test: [`${bin}-cli`, '-a', secrets.password, '--no-auth-warning', 'ping'],
					intervalSec: 10,
					retries: 5
				}
			};
		}
	}
}

/** Dump / restore argv run inside the container (stdout = the dump, stdin = the restore). */
export function dumpCommand(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null }
): { cmd: string[]; env: string[]; ext: string } {
	switch (row.engine) {
		case 'postgres':
			return {
				cmd: [
					'pg_dump',
					'-U',
					row.dbUser ?? 'postgres',
					'-d',
					row.dbName ?? row.dbUser ?? 'postgres',
					'-Fc'
				],
				env: [`PGPASSWORD=${secrets.password}`],
				ext: 'dump'
			};
		case 'mariadb':
			return {
				cmd: [
					'mariadb-dump',
					'-uroot',
					'--single-transaction',
					'--routines',
					'--triggers',
					'--events',
					'--databases',
					row.dbName ?? 'app'
				],
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`],
				ext: 'sql'
			};
		case 'redis':
		case 'valkey': {
			const bin = row.engine === 'redis' ? 'redis-cli' : 'valkey-cli';
			return {
				cmd: [bin, '--no-auth-warning', '--rdb', '/dev/stdout'],
				env: [`REDISCLI_AUTH=${secrets.password}`],
				ext: 'rdb'
			};
		}
	}
}

export function restoreCommand(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null }
): { cmd: string[]; env: string[] } | null {
	switch (row.engine) {
		case 'postgres':
			return {
				cmd: [
					'pg_restore',
					'-U',
					row.dbUser ?? 'postgres',
					'-d',
					row.dbName ?? row.dbUser ?? 'postgres',
					'--clean',
					'--if-exists',
					'--no-owner'
				],
				env: [`PGPASSWORD=${secrets.password}`]
			};
		case 'mariadb':
			return {
				cmd: ['mariadb', '-uroot'],
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`]
			};
		default:
			// RDB restore needs the server stopped and the file swapped under /data; done through the volume, not exec.
			return null;
	}
}

export function connectionInfo(row: DatabaseRow, secrets: { password: string }) {
	const e = ENGINES[row.engine];
	const user =
		row.dbUser ??
		(row.engine === 'postgres' ? 'postgres' : row.engine === 'mariadb' ? 'app' : null);
	const dbName =
		row.dbName ??
		(row.engine === 'postgres'
			? (row.dbUser ?? 'postgres')
			: row.engine === 'mariadb'
				? 'app'
				: null);
	const scheme =
		row.engine === 'postgres' ? 'postgresql' : row.engine === 'mariadb' ? 'mysql' : 'redis';
	const auth = user
		? `${encodeURIComponent(user)}:${encodeURIComponent(secrets.password)}`
		: `:${encodeURIComponent(secrets.password)}`;
	const path = dbName ? `/${dbName}` : '';
	return {
		dockerHost: row.containerName,
		dockerPort: e.port,
		hostPort: row.port,
		user,
		dbName,
		password: secrets.password,
		urlDocker: `${scheme}://${auth}@${row.containerName}:${e.port}${path}`,
		urlHost: row.port ? `${scheme}://${auth}@127.0.0.1:${row.port}${path}` : null
	};
}

// ---- rows --------------------------------------------------------------------------------------
export function listDatabases(db: Db = getDb()): DatabaseRow[] {
	return db.select().from(database).orderBy(database.name).all();
}
export function getDatabase(id: string, db: Db = getDb()): DatabaseRow | undefined {
	return db.select().from(database).where(eq(database.id, id)).get();
}
export function secretsOf(row: Pick<DatabaseRow, 'passwordEnc' | 'rootPasswordEnc'>) {
	return {
		password: decryptSecret(row.passwordEnc),
		rootPassword: row.rootPasswordEnc ? decryptSecret(row.rootPasswordEnc) : null
	};
}

export function createDatabase(input: DatabaseInput, db: Db = getDb()): DatabaseRow {
	const base = slugify(input.name) || 'db';
	const existing = new Set(listDatabases(db).map((r) => r.id));
	let id = base;
	for (let n = 2; existing.has(id); n++) id = `${base}-${n}`;
	const engine = ENGINES[input.engine];
	const now = new Date().toISOString();
	const rows = listDatabases(db);
	const port = input.expose
		? allocateDbPort(rows.map((r) => r.port).filter((p): p is number => p !== null))
		: null;
	const password = generatePassword();
	const rootPassword = input.engine === 'mariadb' ? generatePassword() : null;
	const row: DatabaseRow = {
		id,
		name: input.name,
		engine: input.engine,
		image: engine.image,
		containerName: containerNameFor(id),
		volume: volumeFor(id),
		port,
		dbName: engine.hasUsers ? (input.dbName ?? id.replace(/-/g, '_')) : null,
		dbUser: engine.hasUsers ? (input.dbUser ?? id.replace(/-/g, '_')) : null,
		passwordEnc: encryptSecret(password),
		rootPasswordEnc: rootPassword ? encryptSecret(rootPassword) : null,
		createdAt: now,
		updatedAt: now
	};
	db.insert(database).values(row).run();
	return row;
}

export function deleteDatabaseRow(id: string, db: Db = getDb()): void {
	db.delete(database).where(eq(database.id, id)).run();
}

export function listDumps(databaseId: string, limit = 20, db: Db = getDb()): DumpRow[] {
	return db
		.select()
		.from(dbDump)
		.where(eq(dbDump.databaseId, databaseId))
		.orderBy(desc(dbDump.id))
		.limit(limit)
		.all();
}

// ---- containers --------------------------------------------------------------------------------
/** Pulls the image and creates + starts the container as a job (pulling takes minutes). */
export function provisionDatabase(row: DatabaseRow, deps: { agent?: AgentLike } = {}): Job {
	const a = deps.agent ?? agent;
	return startJob(
		provisionJobKind(row.id),
		async (emit) => {
			if (fake()) {
				emit(`pulling ${row.image}`);
				emit(`created ${row.containerName}`);
				return { ok: true };
			}
			await a.call('docker.network.ensure', { name: 'atc' }, { timeoutMs: 60_000 });
			emit(`pulling ${row.image}`);
			let last = '';
			await a.call(
				'docker.image.pull',
				{ image: row.image },
				{
					timeoutMs: 30 * 60_000,
					onEvent: (event, data) => {
						if (event !== 'progress') return;
						const p = data as { status: string; id?: string };
						const line = p.id ? `${p.id}: ${p.status}` : p.status;
						if (line !== last) emit(line);
						last = line;
					}
				}
			);
			const spec = containerSpec(row, secretsOf(row));
			const engine = ENGINES[row.engine];
			const r = await a.call(
				'docker.container.create',
				{
					name: row.containerName,
					image: row.image,
					env: spec.env,
					cmd: spec.cmd,
					labels: { 'atc.database': row.id, 'atc.engine': row.engine },
					ports: row.port ? [{ container: engine.port, host: row.port, proto: 'tcp' }] : [],
					volumes: [{ name: row.volume, path: engine.dataPath }],
					binds: [],
					nofile: 65536,
					healthcheck: spec.healthcheck,
					start: true
				},
				{ timeoutMs: 180_000 }
			);
			emit(`started ${row.containerName} (${r.id})`);
			return { ok: true, id: r.id };
		},
		{ exclusive: true }
	);
}

export async function destroyDatabase(
	row: DatabaseRow,
	opts: { removeVolume: boolean },
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (!fake()) {
		await a
			.call(
				'docker.container.action',
				{ id: row.containerName, action: 'remove', timeoutSec: 10 },
				{ timeoutMs: 120_000 }
			)
			.catch(() => undefined);
		if (opts.removeVolume)
			await a
				.call('docker.volume.remove', { name: row.volume }, { timeoutMs: 60_000 })
				.catch(() => undefined);
	}
	deleteDatabaseRow(row.id, db);
}

// ---- dumps -------------------------------------------------------------------------------------
export function dumpPath(
	row: Pick<DatabaseRow, 'id' | 'engine' | 'dbName' | 'dbUser'>,
	ext: string,
	now = new Date()
): string {
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	return `${DUMPS_DIR()}/${row.id}/${stamp}.${ext}`;
}

export function dumpDatabase(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; now?: () => Date } = {}
): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const now = deps.now ?? (() => new Date());
	const { cmd, env, ext } = dumpCommand(row, secretsOf(row));
	const path = dumpPath(row, ext, now());
	const [inserted] = db
		.insert(dbDump)
		.values({ databaseId: row.id, path, status: 'running', createdAt: now().toISOString() })
		.returning({ id: dbDump.id })
		.all();
	const dumpId = inserted.id;
	return startJob(
		dumpJobKind(row.id),
		async (emit) => {
			try {
				let bytes = 0;
				if (fake()) {
					emit(`$ ${cmd[0]} … > ${path}`);
					bytes = 1234;
				} else {
					await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
					emit(`$ docker exec ${row.containerName} ${cmd.join(' ')} > ${path}`);
					const r = await a.call(
						'docker.exec',
						{ id: row.containerName, cmd, env, stdoutFile: path, timeoutMs: 6 * 3_600_000 },
						{
							timeoutMs: 6 * 3_600_000 + 60_000,
							onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
						}
					);
					if (r.exitCode !== 0) throw new Error(`dump exited with ${r.exitCode}`);
					bytes = r.bytes;
				}
				db.update(dbDump)
					.set({ status: 'ok', size: bytes, finishedAt: now().toISOString() })
					.where(eq(dbDump.id, dumpId))
					.run();
				emit(`== done (${bytes} bytes)`);
				return { id: dumpId, path, bytes };
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				db.update(dbDump)
					.set({ status: 'failed', error: msg, finishedAt: now().toISOString() })
					.where(eq(dbDump.id, dumpId))
					.run();
				if (!fake())
					await a.call('fs.delete', { paths: [path], recursive: false }).catch(() => undefined);
				throw e;
			}
		},
		{ exclusive: true }
	);
}

export function restoreDatabase(
	row: DatabaseRow,
	dump: DumpRow,
	deps: { agent?: AgentLike } = {}
): Job {
	const a = deps.agent ?? agent;
	const rc = restoreCommand(row, secretsOf(row));
	if (!rc) throw new DatabaseError('engine', 'restore via exec is not supported for this engine');
	return startJob(
		restoreJobKind(row.id),
		async (emit) => {
			emit(`$ docker exec -i ${row.containerName} ${rc.cmd.join(' ')} < ${dump.path}`);
			if (fake()) return { ok: true };
			const r = await a.call(
				'docker.exec',
				{
					id: row.containerName,
					cmd: rc.cmd,
					env: rc.env,
					stdinFile: dump.path,
					timeoutMs: 6 * 3_600_000
				},
				{
					timeoutMs: 6 * 3_600_000 + 60_000,
					onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
				}
			);
			if (r.exitCode !== 0) throw new Error(`restore exited with ${r.exitCode}`);
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

export async function deleteDump(
	dump: DumpRow,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (!fake())
		await a.call('fs.delete', { paths: [dump.path], recursive: false }).catch(() => undefined);
	db.delete(dbDump).where(eq(dbDump.id, dump.id)).run();
}
