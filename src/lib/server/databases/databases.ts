// Panel-managed databases: one container per instance on the `atc` bridge network, data in a named
// volume, credentials generated here and kept encrypted. Host (pm2) apps reach an instance through a
// loopback port; docker apps by container name. Research and image notes: docs/research/docker.md.
import { errMessage } from '#lib/shared/error-message.js';
import { removeGone } from '#lib/server/host/remove-files.js';
import { fake } from '#lib/server/fake.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { basename } from 'node:path';
import { and, count, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { log } from '#lib/server/log.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import * as m from '#lib/paraglide/messages.js';
import { swapContainer } from '#lib/server/docker/container-swap.js';
import { portListening } from '#lib/server/host/host-ports.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { database, dbDump } from '#lib/server/db/schema.js';
import { follow, settled, startJob, type Job } from '#lib/server/platform/jobs.js';
import { slugify } from '#lib/server/apps/slug.js';
import type { AgentLike } from '#lib/server/apps/deploy.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { fakeAddManaged, fakeRemoveManaged } from '#lib/server/docker/docker-fake.js';
import {
	dataPathOf,
	pgMajorOf,
	engineRepo,
	ENGINES,
	IMAGE_TAG,
	imageVersion,
	isReservedName,
	UPLOAD_EXTENSIONS,
	kvMaxMemoryMb
} from '#lib/databases.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { mariaLoadCommand, pgLoadCommand } from '#lib/server/databases/db-load.js';
import { MYSQL_MARK, pgMark } from '#lib/shared/db-data-marks.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

export type DatabaseRow = typeof database.$inferSelect;
export type DumpRow = typeof dbDump.$inferSelect;
export type Engine = DatabaseRow['engine'];

export { ENGINES };

export const DB_PORT_RANGE = { min: 5000, max: 5999 } as const;
export const DUMPS_DIR = () => `${config.DATA_DIR}/dumps`;
export const dumpJobKind = (id: string) => `db.dump:${id}`;
export const restoreJobKind = (id: string) => `db.restore:${id}`;
export const provisionJobKind = (id: string) => `db.provision:${id}`;
export const updateJobKind = (id: string) => `db.update:${id}`;
export const passwordJobKind = (id: string) => `db.password:${id}`;

// ---- one piece of work per database ---------------------------------------------------------------
// A restore, a change of settings, a new password, an update and a removal each stop, replace or
// rewrite the container or what it holds; two of them at once cut each other in the middle (a port
// change recreated the container under a running restore; audit 2026-12-23). The job kinds differ, so
// "one job of a kind" never saw it. Every such piece of work holds its database alone; a dump only
// reads and holds it shared (two dumps of one database are still refused by their kind). A job
// started from inside one that holds the database (the dump an update takes first) is part of it.
export type DatabaseHold = 'alone' | 'shared';
export class DatabaseBusyError extends Error {
	constructor() {
		super(m.db_error_busy());
	}
}
const holds = new Map<string, { alone: boolean; shared: number }>();
const insideDatabase = new AsyncLocalStorage<ReadonlySet<string>>();
/** Whether work on the database is under way. */
export const databaseBusy = (id: string): boolean => holds.has(id);

/** Holds the database until the returned release is called; throws DatabaseBusyError otherwise. */
export function claimDatabase(id: string, mode: DatabaseHold): () => void {
	const held = holds.get(id);
	if (held && (held.alone || mode === 'alone')) throw new DatabaseBusyError();
	if (mode === 'alone') holds.set(id, { alone: true, shared: 0 });
	else holds.set(id, { alone: false, shared: (held?.shared ?? 0) + 1 });
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const now = holds.get(id);
		if (!now) return;
		if (now.alone || now.shared <= 1) holds.delete(id);
		else now.shared--;
	};
}

/** Runs `work` with the database held alone: what is no job (start, stop, removal). */
export async function withDatabase<T>(id: string, work: () => Promise<T>): Promise<T> {
	const held = insideDatabase.getStore();
	if (held?.has(id)) return work();
	const release = claimDatabase(id, 'alone');
	try {
		return await insideDatabase.run(new Set([...(held ?? []), id]), work);
	} finally {
		release();
	}
}

/**
 * Reads a database as a dump does, beside others that only read. Work that changes it (a load, a new
 * password) is waited for: a copy of it half way through would look like a good one.
 */
export async function shareDatabase<T>(
	id: string,
	signal: AbortSignal,
	work: () => Promise<T>,
	{ waitMs = 10 * 60_000, stepMs = 1000 } = {}
): Promise<T> {
	if (insideDatabase.getStore()?.has(id)) return work();
	const until = Date.now() + waitMs;
	let release: (() => void) | null = null;
	while (!release) {
		try {
			release = claimDatabase(id, 'shared');
		} catch (e) {
			if (Date.now() >= until) throw e;
			await new Promise((r) => setTimeout(r, stepMs));
			signal.throwIfAborted();
		}
	}
	try {
		return await work();
	} finally {
		release();
	}
}

/** `startJob` for work on one database, which it holds from now until the job ends. */
export function databaseJob(
	id: string,
	mode: DatabaseHold,
	kind: string,
	run: Parameters<typeof startJob>[1],
	opts?: Parameters<typeof startJob>[2]
): Job {
	const held = insideDatabase.getStore();
	if (held?.has(id)) return startJob(kind, run, opts);
	const release = claimDatabase(id, mode);
	try {
		return startJob(
			kind,
			(emit, signal) =>
				insideDatabase
					.run(new Set([...(held ?? []), id]), () => run(emit, signal))
					.finally(release),
			opts
		);
	} catch (e) {
		release();
		throw e;
	}
}

const ident = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'identifier');
/** What `databaseInput` says of a name the server keeps for itself. */
export const RESERVED_NAME = 'reserved';
export const databaseInput = z
	.object({
		name: z.string().trim().min(1).max(80),
		engine: z.enum(['postgres', 'mariadb', 'redis', 'valkey']),
		dbName: ident.optional().or(z.literal('').transform(() => undefined)),
		dbUser: ident.optional().or(z.literal('').transform(() => undefined)),
		/** Image version tag of the engine's official repository; empty = the pinned default. */
		version: z
			.string()
			.trim()
			.regex(IMAGE_TAG)
			.optional()
			.or(z.literal('').transform(() => undefined)),
		/** Publish a loopback port for host apps. */
		expose: z.boolean().default(true)
	})
	.superRefine((v, ctx) => {
		for (const key of ['dbName', 'dbUser'] as const)
			if (v[key] !== undefined && isReservedName(v.engine, key, v[key]))
				ctx.addIssue({ code: 'custom', path: [key], message: RESERVED_NAME });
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

/**
 * Ports of the database range that something else on the server listens on, as far as the first free
 * one: what a new database skips. The port came from the panel's own records alone, so with 5000
 * taken by another program the first database could never be made (audit 2026-12-23).
 */
export async function busyDbPorts(
	taken: readonly number[],
	listening: (port: number) => Promise<boolean> = portListening
): Promise<number[]> {
	const busy: number[] = [];
	if (fake()) return busy;
	for (;;) {
		let port: number;
		try {
			port = allocateDbPort([...taken, ...busy]);
		} catch {
			return busy;
		}
		if (!(await listening(port))) return busy;
		busy.push(port);
	}
}
const recordedPorts = (db: Db): number[] =>
	listDatabases(db)
		.map((r) => r.port)
		.filter((p): p is number => p !== null);

/** Container environment / command for the engine's official image (init vars apply once). */
export function containerSpec(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'> & { memoryMb?: number | null },
	secrets: { password: string; rootPassword: string | null },
	/** `appendonly: false` starts redis/valkey without AOF so it reads dump.rdb (RDB restore). */
	opts: { appendonly?: boolean } = {}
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
					// over TCP: while the image sets the data directory up, it answers on its socket only;
					// without -d pg_isready connects to a database named after the user, which logs a FATAL every 10 s
					test: [
						'pg_isready',
						'-h',
						'127.0.0.1',
						'-U',
						row.dbUser ?? 'postgres',
						'-d',
						row.dbName ?? row.dbUser ?? 'postgres'
					],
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
				// for the health check: as an argument every account of the server could read the password
				// in the list of processes, every ten seconds
				env: { REDISCLI_AUTH: secrets.password },
				cmd: [
					`${bin}-server`,
					'--requirepass',
					secrets.password,
					'--appendonly',
					opts.appendonly === false ? 'no' : 'yes',
					// under a limit: it refuses new writes before the system ends it with what it holds
					...(row.memoryMb
						? [
								'--maxmemory',
								`${kvMaxMemoryMb(row.memoryMb)}mb`,
								'--maxmemory-policy',
								'noeviction'
							]
						: [])
				],
				healthcheck: {
					test: [`${bin}-cli`, 'ping'],
					intervalSec: 10,
					retries: 5
				}
			};
		}
	}
}

/**
 * The database of the app in pg_dump's own format; when an app or a person made more in the same
 * server (another database, a role), everything, as SQL: a dump of one would leave the rest out.
 */
export const PG_DUMP = [
	'u=$1; d=$2',
	'ask() { psql -U "$u" -d "$1" -v ON_ERROR_STOP=1 -v u="$u" -v d="$d" -tA; }',
	'more=$(ask postgres <<"SQL"',
	"select (select count(*) from pg_database where not datistemplate and datname not in (:'d', 'postgres'))",
	" + (select count(*) from pg_roles where rolname !~ '^pg_' and rolname not in (:'u', 'postgres'));",
	'SQL',
	') || exit 1',
	// the maintenance database counts once somebody put a table there
	'if [ "$d" != postgres ]; then own=$(ask postgres <<"SQL"',
	"select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema';",
	'SQL',
	') || exit 1; more=$((more + own)); fi',
	'[ "$more" = 0 ] && exec pg_dump -U "$u" -d "$d" -Fc',
	'exec pg_dumpall -U "$u" --clean --if-exists'
].join('\n');

/** Every database but the server's own, and the accounts somebody made beside the app's. */
export const MARIADB_DUMP = [
	'ask() { mariadb -uroot -N -B -e "$1"; }',
	`dbs=$(ask "select schema_name from information_schema.schemata where schema_name not in ('mysql', 'information_schema', 'performance_schema', 'sys') and schema_name <> '$1'") || exit 1`,
	// one name per argument, whatever is in it
	'app=$1; user=$2; set -- "$app"',
	'while IFS= read -r n; do [ -z "$n" ] || set -- "$@" "$n"; done <<EOF\n$dbs\nEOF',
	'mariadb-dump -uroot --single-transaction --routines --triggers --events --databases "$@" || exit 1',
	`others=$(ask "select count(*) from mysql.global_priv where user not in ('root', 'mariadb.sys', 'healthcheck', '', 'PUBLIC', '$user')") || exit 1`,
	'[ "$others" = 0 ] && exit 0',
	// the server's own accounts and the app's keep the password of the server it is loaded into
	// (`.` stands for the quotes around a name)
	'accounts=$(mariadb-dump -uroot --system=users --insert-ignore) || exit 1',
	'printf "%s\\n" "$accounts" | grep -vE "(USER|EXISTS|TO) .(root|mariadb[.]sys|healthcheck|$user).@"'
].join('\n');

/** Dump / restore argv run inside the container (stdout = the dump, stdin = the restore). */
export function dumpCommand(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null }
): { cmd: string[]; env: string[]; ext: string } {
	switch (row.engine) {
		case 'postgres':
			return {
				cmd: [
					'sh',
					'-c',
					PG_DUMP,
					'dump',
					row.dbUser ?? 'postgres',
					row.dbName ?? row.dbUser ?? 'postgres'
				],
				env: [`PGPASSWORD=${secrets.password}`],
				ext: 'dump'
			};
		case 'mariadb':
			return {
				cmd: ['sh', '-c', MARIADB_DUMP, 'dump', row.dbName ?? 'app', row.dbUser ?? 'app'],
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`],
				ext: 'sql'
			};
		case 'redis':
		case 'valkey': {
			const bin = row.engine === 'redis' ? 'redis-cli' : 'valkey-cli';
			// `--rdb` streams the replication payload, which ends in a 40-byte EOF marker the server
			// refuses to load back (CRC error); SAVE writes a clean file and the server reads it later.
			const script = [
				`c="${bin} --no-auth-warning"`,
				'i=0',
				'until $c SAVE | grep -q OK; do i=$((i+1)); [ "$i" -ge 120 ] && exit 1; sleep 1; done',
				`cat ${ENGINES[row.engine].dataPath}/dump.rdb`
			].join('; ');
			return { cmd: ['sh', '-c', script], env: [`REDISCLI_AUTH=${secrets.password}`], ext: 'rdb' };
		}
	}
}

/** `foreign`: the file is not one the panel wrote. */
export function restoreCommand(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null },
	foreign = false
): { cmd: string[]; env: string[] } | null {
	switch (row.engine) {
		case 'postgres':
			return {
				cmd: pgLoadCommand(
					row.dbUser ?? 'postgres',
					row.dbName ?? row.dbUser ?? 'postgres',
					foreign
				),
				env: [`PGPASSWORD=${secrets.password}`]
			};
		case 'mariadb':
			return {
				cmd: mariaLoadCommand(row.dbName ?? 'app', foreign),
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`]
			};
		default:
			// key/value stores: see `restoreRdb` (file swap plus two container recreations)
			return null;
	}
}

/**
 * Shell that puts an uploaded RDB in place as dump.rdb: a `--rdb` stream from an older panel
 * version ends in a 40-byte hex EOF marker that is cut off; the AOF is removed so the server
 * reads the RDB on its next start without AOF.
 */
export function rdbRestoreScript(dataPath: string): string {
	const f = `${dataPath}/dump.rdb`;
	return [
		`cat > ${f}.restore`,
		`if tail -c 40 ${f}.restore | grep -qxE '[0-9a-f]{40}'; then head -c $(($(wc -c < ${f}.restore) - 40)) ${f}.restore > ${f}.tmp && mv ${f}.tmp ${f}.restore; fi`,
		`rm -rf ${dataPath}/appendonlydir ${dataPath}/appendonly.aof*`,
		`mv ${f}.restore ${f}`,
		// the Alpine images have neither `chown --reference` nor a negative `head -c`
		`chown "$(stat -c %u:%g ${dataPath})" ${f}`
	].join(' && ');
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
export function listDatabases(db: DbOrTx = getDb()): DatabaseRow[] {
	return db.select().from(database).orderBy(database.name).all();
}
/** `{id, name}` of every managed database, for pickers and labels. */
export function listDatabaseNames(db: Db = getDb()): { id: string; name: string }[] {
	return db
		.select({ id: database.id, name: database.name })
		.from(database)
		.orderBy(database.name)
		.all();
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

/** The name derived from the label, with an ending when the server keeps it for itself. */
const freeName = (engine: Engine, name: string): string =>
	isReservedName(engine, 'dbName', name) || isReservedName(engine, 'dbUser', name)
		? `${name}_db`
		: name;

export function createDatabase(
	input: DatabaseInput,
	db: DbOrTx = getDb(),
	/** Ports something else on the server listens on (`busyDbPorts`). */
	busy: readonly number[] = []
): DatabaseRow {
	const base = slugify(input.name) || 'db';
	const existing = new Set(listDatabases(db).map((r) => r.id));
	let id = base;
	for (let n = 2; existing.has(id); n++) id = `${base}-${n}`;
	const engine = ENGINES[input.engine];
	const now = new Date().toISOString();
	const rows = listDatabases(db);
	const port = input.expose
		? allocateDbPort([...rows.map((r) => r.port).filter((p): p is number => p !== null), ...busy])
		: null;
	const inner = freeName(input.engine, id.replace(/-/g, '_'));
	const password = generatePassword();
	const rootPassword = input.engine === 'mariadb' ? generatePassword() : null;
	const row: DatabaseRow = {
		id,
		name: input.name,
		engine: input.engine,
		image: input.version ? `${engineRepo(input.engine)}:${input.version}` : engine.image,
		containerName: containerNameFor(id),
		volume: volumeFor(id),
		port,
		dbName: engine.hasUsers ? (input.dbName ?? inner) : null,
		dbUser: engine.hasUsers ? (input.dbUser ?? inner) : null,
		passwordEnc: encryptSecret(password),
		rootPasswordEnc: rootPassword ? encryptSecret(rootPassword) : null,
		pending: null,
		memoryMb: null,
		made: false,
		createdAt: now,
		updatedAt: now
	};
	db.insert(database).values(row).run();
	return row;
}

export function deleteDatabaseRow(id: string, db: Db = getDb()): void {
	db.delete(database).where(eq(database.id, id)).run();
}

/** The extension of a file name, matched against UPLOAD_EXTENSIONS (longest first). */
export function uploadExtension(engine: Engine, fileName: string): string | null {
	const lower = fileName.toLowerCase();
	return (
		[...UPLOAD_EXTENSIONS[engine]]
			.sort((a, b) => b.length - a.length)
			.find((ext) => lower.endsWith(`.${ext}`)) ?? null
	);
}
/** Target path of an uploaded dump: the dumps dir, a timestamp and the upload's own base name. */
export function uploadedDumpPath(
	row: Pick<DatabaseRow, 'id'>,
	fileName: string,
	now = new Date()
): string {
	const base = fileName
		.replace(/^.*[\\/]/, '')
		.replace(/[^A-Za-z0-9._-]+/g, '_')
		.slice(0, 120);
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	return `${DUMPS_DIR()}/${row.id}/${stamp}${UPLOADED}${base}`;
}
const UPLOADED = '-upload-';
const isUploaded = (dump: Pick<DumpRow, 'path'>): boolean => basename(dump.path).includes(UPLOADED);
/** Records a dump file that was uploaded (already on disk) as a finished dump. */
export function registerUploadedDump(
	row: Pick<DatabaseRow, 'id'>,
	path: string,
	size: number,
	db: Db = getDb(),
	now = new Date()
): number {
	const [inserted] = db
		.insert(dbDump)
		.values({
			databaseId: row.id,
			path,
			size,
			status: 'ok',
			createdAt: now.toISOString(),
			finishedAt: now.toISOString()
		})
		.returning({ id: dbDump.id })
		.all();
	return inserted.id;
}

export const countDumps = (databaseId: string, db: Db = getDb()): number =>
	db.select({ n: count() }).from(dbDump).where(eq(dbDump.databaseId, databaseId)).get()?.n ?? 0;
export function listDumps(databaseId: string, limit = 20, db: Db = getDb()): DumpRow[] {
	return db
		.select()
		.from(dbDump)
		.where(eq(dbDump.databaseId, databaseId))
		.orderBy(desc(dbDump.id))
		.limit(limit)
		.all();
}

/** One dump of a database by its id, however many newer ones there are. */
export const getDump = (databaseId: string, id: number, db: Db = getDb()): DumpRow | undefined =>
	db
		.select()
		.from(dbDump)
		.where(and(eq(dbDump.databaseId, databaseId), eq(dbDump.id, id)))
		.get();

/** Why the panel took a dump by itself; such a dump has it in front of its file name. */
export type AutoDump = 'deploy' | 'load';
/** Dumps the panel took by itself that are kept, for each database and reason. */
export const AUTO_DUMPS_KEPT = 5;
const autoOf = (d: Pick<DumpRow, 'path'>): AutoDump | null =>
	(/\/(deploy|load)-[^/]+$/.exec(d.path)?.[1] as AutoDump | undefined) ?? null;

/**
 * Removes the dumps the panel took by itself beyond the newest few: one before every deploy of an
 * app that asks for it, one before every load that cannot be taken back. Dumps an admin took, put
 * there or pulled out of a backup are theirs and stay. Audit 2026-12-23: nothing ever removed any,
 * and an app deployed often filled the disk with dumps of its database.
 */
export async function pruneAutoDumps(
	databaseId: string,
	kind: AutoDump,
	deps: { db?: Db; agent?: AgentLike; keep?: number } = {}
): Promise<number> {
	const db = deps.db ?? getDb();
	const old = db
		.select()
		.from(dbDump)
		.where(and(eq(dbDump.databaseId, databaseId), ne(dbDump.status, 'running')))
		.orderBy(desc(dbDump.id))
		.all()
		.filter((d) => autoOf(d) === kind)
		// one that failed left no file: it does not take the place of a good one
		.filter(
			(d, i, all) =>
				all.slice(0, i + 1).filter((x) => x.status === 'ok').length >
					(deps.keep ?? AUTO_DUMPS_KEPT) || d.status !== 'ok'
		);
	let gone = 0;
	for (const d of old)
		await deleteDump(d, db, deps.agent ?? agent).then(
			() => gone++,
			(err: unknown) => log.warn({ err, path: d.path }, 'database: an old dump is not removed')
		);
	return gone;
}

// ---- containers --------------------------------------------------------------------------------
/** Pulls the image and creates + starts the container as a job (pulling takes minutes). */
export async function pullWithProgress(
	a: AgentLike,
	image: string,
	emit: (line: string) => void
): Promise<void> {
	emit(`pulling ${image}`);
	let last = '';
	await a.call(
		'docker.image.pull',
		{ image },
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
}

/** Creates (and starts) the container of a database on its volume; `path` is where its data is. */
export function createContainerOf(
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	path: string,
	/** `image`: the id of the image to make it from, when that is not the one the tag names now. */
	opts: {
		appendonly?: boolean;
		start?: boolean;
		labels?: Record<string, string>;
		image?: string;
	} = {}
): Promise<{ id: string }> {
	const spec = containerSpec(row, secrets, opts);
	return a.call(
		'docker.container.create',
		{
			name: row.containerName,
			image: opts.image ?? row.image,
			env: spec.env,
			restartPolicy: 'unless-stopped',
			cmd: spec.cmd,
			labels: {
				...(opts.labels ?? { 'atc.database': row.id, 'atc.engine': row.engine }),
				// the name the id stands for: the list shows it, and its newer copy as an update
				...(opts.image ? { 'atc.image': row.image } : {})
			},
			ports: row.port
				? [{ container: ENGINES[row.engine].port, host: row.port, proto: 'tcp' }]
				: [],
			volumes: [{ name: row.volume, path }],
			binds: [],
			nofile: 65536,
			...(row.memoryMb ? { memoryBytes: row.memoryMb * 1024 ** 2 } : {}),
			healthcheck: spec.healthcheck,
			start: opts.start ?? true
		},
		{ timeoutMs: 180_000 }
	);
}

const PORT_TAKEN = /port is already allocated|address already in use|failed to bind/i;
/**
 * Makes the container of a new database. When its port turns out to be somebody else's (taken since
 * it was chosen, or by something that listens on another address), once more on the next free one:
 * making it again by hand chose the same port every time.
 */
async function createOnFreePort(
	theDb: () => Db,
	a: AgentLike,
	row: DatabaseRow,
	path: string,
	emit: (line: string) => void
): Promise<{ id: string }> {
	try {
		return await createContainerOf(a, row, secretsOf(row), path);
	} catch (e) {
		if (row.port === null || !PORT_TAKEN.test(errMessage(e))) throw e;
		const db = theDb();
		const used = [...recordedPorts(db), row.port];
		const port = allocateDbPort([...used, ...(await busyDbPorts(used))]);
		db.update(database).set({ port }).where(eq(database.id, row.id)).run();
		emit(`-- port ${row.port} is in use by something else on this server; ${port} instead`);
		return createContainerOf(a, { ...row, port }, secretsOf(row), path);
	}
}

/**
 * A volume of that name from before this database was asked for holds somebody's data, made with a
 * password nobody here knows: a new server started on it answered no login (audit 2026-12-26). One
 * made since then is of an earlier try of this database.
 */
async function refuseForeignVolume(a: AgentLike, row: DatabaseRow): Promise<void> {
	const { volumes } = await a.call('docker.volumes', {}, { timeoutMs: 60_000 });
	const there = volumes.find((v) => v.name === row.volume);
	// Docker writes whole seconds
	const second = (at: string): number => Math.floor(Date.parse(at) / 1000);
	if (there && !(there.created !== null && second(there.created) >= second(row.createdAt)))
		throw new Error(m.db_error_volume_taken({ volume: row.volume }));
}

export function provisionDatabase(
	row: DatabaseRow,
	/** `pulled`: the image is here already (a restore gets it before it stops anything). */
	deps: { db?: Db; agent?: AgentLike; waitMs?: number; pulled?: boolean } = {}
): Job {
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		provisionJobKind(row.id),
		async (emit) => {
			const setUp = (): void =>
				void (deps.db ?? getDb())
					.update(database)
					.set({ made: true })
					.where(eq(database.id, row.id))
					.run();
			if (fake()) {
				emit(`pulling ${row.image}`);
				emit(`created ${row.containerName}`);
				fakeAddManaged({
					name: row.containerName,
					image: row.image,
					volume: row.volume,
					port: row.port,
					containerPort: ENGINES[row.engine].port,
					labels: { 'atc.database': row.id, 'atc.engine': row.engine }
				});
				setUp();
				return { ok: true };
			}
			if (!row.made) await refuseForeignVolume(a, row);
			await a.call('docker.network.ensure', { name: 'atc' }, { timeoutMs: 60_000 });
			if (!deps.pulled) await pullWithProgress(a, row.image, emit);
			const r = await createOnFreePort(
				() => deps.db ?? getDb(),
				a,
				row,
				await dataPathIn(a, row),
				emit
			);
			emit(`started ${row.containerName} (${r.id})`);
			setUp();
			// the first start sets the data directory up; a dump or an app would fail until then
			emit('== waiting until it answers');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`${row.name} started but does not answer; see the log of its container`);
			emit('== done');
			return { ok: true, id: r.id };
		},
		{ exclusive: true }
	);
}

/** A container by its name; null when there is none. */
const containerNamed = (a: AgentLike, name: string) =>
	a.call('docker.container.inspect', { id: name }, { timeoutMs: 20_000 }).catch((e: unknown) => {
		if (e instanceof AgentError && e.code === 'not_found') return null;
		throw e;
	});

/**
 * The container of a database as it was before a restore that did not end: the one the restore set
 * aside (`aside`) gets its name back and is started. No image is pulled for that, so it comes back
 * with the registry out of reach, and with the release it ran (audit 2026-12-23: the old one was
 * removed and made again from its tag). Safe to run again: a container that is back already is
 * started and asked; one that is gone (removed by hand, a journal of before 1.62.7) is made again
 * from the record.
 */
export async function databaseBack(
	id: string,
	name: string,
	aside: string | undefined,
	deps: { agent?: AgentLike; db?: Db; waitMs?: number; emit?: (line: string) => void } = {}
): Promise<void> {
	if (fake()) return;
	const a = deps.agent ?? agent;
	const emit = deps.emit ?? (() => undefined);
	const row = getDatabase(id, deps.db ?? getDb());
	const ours = (c: { labels: Record<string, string> }) => c.labels['atc.database'] === id;
	const drop = async (container: string) => {
		for (const action of ['stop', 'remove'] as const)
			await a.call(
				'docker.container.action',
				{ id: container, action, timeoutSec: 60 },
				{ timeoutMs: 180_000 }
			);
	};
	const old = aside ? await containerNamed(a, aside) : null;
	let there = await containerNamed(a, name);
	// only a container the panel made for this database is ever taken away
	if (there && !ours(there))
		throw new Error(`the container ${name} is not the one of this database; it was left alone`);
	if (old && aside) {
		if (!ours(old)) throw new Error(`the container ${aside} is not the one of this database`);
		// what the restore put in its place
		if (there) await drop(name);
		emit(`-- ${aside} is ${name} again`);
		await a.call('docker.container.rename', { id: aside, name }, { timeoutMs: 60_000 });
		there = await containerNamed(a, name);
	} else if (there && row && !there.mounts.some((mount) => mount.source === row.volume)) {
		// on another volume than the record names: the half-made one of the restore
		await drop(name);
		there = null;
	}
	if (!there) {
		if (row)
			await follow(provisionDatabase(row, { db: deps.db, agent: a, waitMs: deps.waitMs }), emit);
		return;
	}
	if (there.state !== 'running')
		await a.call(
			'docker.container.action',
			{ id: name, action: 'start', timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	if (!(await answers({ containerName: name }, a, deps.waitMs)))
		throw new Error(`${name} started but does not answer; see the log of its container`);
}

// ---- settings ----------------------------------------------------------------------------------
export type DatabasePatch = {
	name: string;
	/** Only for engines with users; undefined keeps the current value. */
	dbName?: string;
	dbUser?: string;
	expose: boolean;
	/** Memory limit in MiB, null for none; undefined keeps the current one. */
	memoryMb?: number | null;
};

/** The row after a patch; `changed` says which parts need a container rebuild or SQL renames. */
export function applyPatch(
	row: DatabaseRow,
	patch: DatabasePatch,
	usedPorts: number[],
	now = new Date()
): { next: DatabaseRow; renames: boolean; rebuild: boolean } {
	const hasUsers = ENGINES[row.engine].hasUsers;
	const dbName = hasUsers ? (patch.dbName ?? row.dbName) : row.dbName;
	const dbUser = hasUsers ? (patch.dbUser ?? row.dbUser) : row.dbUser;
	const port = patch.expose
		? (row.port ?? allocateDbPort(usedPorts.filter((p) => p !== row.port)))
		: null;
	const memoryMb = patch.memoryMb === undefined ? row.memoryMb : patch.memoryMb;
	const renames = dbName !== row.dbName || dbUser !== row.dbUser;
	const rebuild = renames || port !== row.port || memoryMb !== row.memoryMb;
	return {
		next: {
			...row,
			name: patch.name,
			dbName,
			dbUser,
			port,
			memoryMb,
			updatedAt: now.toISOString()
		},
		renames,
		rebuild
	};
}

/** One command run inside the container of a database; `or` is tried when it fails. */
export type DbStep = {
	cmd: string[];
	env: string[];
	label: string;
	or?: { cmd: string[]; env: string[] };
};

/**
 * SQL steps that rename the database and/or the user inside the running container, in order. Each
 * can be run again: a step whose work is done already does nothing. A run that failed half way left
 * the temporary role behind and the user renamed, and the second try stopped at both (audit
 * 2026-12-23).
 */
export function renameCommands(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	next: Pick<DatabaseRow, 'dbName' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null },
	tempPassword: string
): DbStep[] {
	const out: DbStep[] = [];
	if (row.engine === 'postgres') {
		const oldUser = row.dbUser ?? 'postgres';
		const newUser = next.dbUser ?? oldUser;
		const psql = (user: string, password: string, ...sql: string[]) => ({
			cmd: [
				'psql',
				'-v',
				'ON_ERROR_STOP=1',
				'-U',
				user,
				'-d',
				'postgres',
				...sql.flatMap((q) => ['-c', q])
			],
			env: [`PGPASSWORD=${password}`]
		});
		if (newUser !== oldUser) {
			// a role cannot rename itself: a throwaway superuser does it and is dropped afterwards
			const temp = [
				'DROP ROLE IF EXISTS atc_rename',
				`CREATE ROLE atc_rename SUPERUSER LOGIN PASSWORD '${tempPassword}'`
			];
			out.push({
				...psql(oldUser, secrets.password, ...temp),
				// run again after the role was renamed: only the new name can sign in
				or: psql(newUser, secrets.password, ...temp),
				label: 'create temporary role'
			});
			out.push({
				...psql(
					'atc_rename',
					tempPassword,
					`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${oldUser}') THEN ALTER ROLE "${oldUser}" RENAME TO "${newUser}"; END IF; END $$`
				),
				label: `rename role ${oldUser} → ${newUser}`
			});
			out.push({
				...psql(newUser, secrets.password, 'DROP ROLE IF EXISTS atc_rename'),
				label: 'drop temporary role'
			});
		}
		const oldDb = row.dbName ?? oldUser;
		const newDb = next.dbName ?? oldDb;
		if (newDb !== oldDb) {
			out.push({
				...psql(
					newUser,
					secrets.password,
					`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${oldDb}' AND pid <> pg_backend_pid()`
				),
				label: `disconnect sessions of ${oldDb}`
			});
			out.push({
				...psql(
					newUser,
					secrets.password,
					`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_database WHERE datname = '${oldDb}') THEN ALTER DATABASE "${oldDb}" RENAME TO "${newDb}"; END IF; END $$`
				),
				label: `rename database ${oldDb} → ${newDb}`
			});
		}
	} else if (row.engine === 'mariadb') {
		const oldUser = row.dbUser ?? 'app';
		const newUser = next.dbUser ?? oldUser;
		if (newUser !== oldUser)
			out.push({
				// only while the old name is there: run again, it has nothing left to rename
				cmd: [
					'sh',
					'-c',
					`n=$(mariadb -uroot -N -B -e "SELECT COUNT(*) FROM mysql.user WHERE User='${oldUser}' AND Host='%'") || exit 1; [ "$n" = 0 ] || mariadb -uroot -e "RENAME USER '${oldUser}'@'%' TO '${newUser}'@'%'"`
				],
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`],
				label: `rename user ${oldUser} → ${newUser}`
			});
	}
	return out;
}

/** Runs the steps inside the container of the database, in order; the first that fails ends them. */
async function runSteps(
	a: AgentLike,
	row: Pick<DatabaseRow, 'containerName'>,
	steps: readonly DbStep[],
	emit: (line: string) => void
): Promise<void> {
	const run = (c: { cmd: string[]; env: string[] }) =>
		a.call(
			'docker.exec',
			{ id: row.containerName, cmd: c.cmd, env: c.env, timeoutMs: 120_000 },
			{
				timeoutMs: 180_000,
				onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
			}
		);
	for (const step of steps) {
		emit(`== ${step.label}`);
		if (fake()) continue;
		let r = await run(step);
		if (r.exitCode !== 0 && step.or) r = await run(step.or);
		if (r.exitCode !== 0) throw new Error(`${step.label}: exited with ${r.exitCode}`);
	}
}

// ---- a change that was cut -------------------------------------------------------------------------
// The names and the password of a database change on the server first and in the panel's record
// after. Between the two the record said the old ones: the connection details, the dumps and the
// health check used names or a password the server no longer took, and for a password nobody knew
// the new one (audit 2026-12-23). What a change turns the database into is written to its record
// before the first step (`pending`) and cleared with the last. One that was cut is settled by asking
// the database which of the two it takes.
export type PendingChange = {
	passwordEnc?: string;
	dbName?: string | null;
	dbUser?: string | null;
};
export function pendingOf(row: Pick<DatabaseRow, 'pending'>): PendingChange | null {
	if (!row.pending) return null;
	try {
		return JSON.parse(row.pending) as PendingChange;
	} catch {
		return null;
	}
}
function setPending(db: Db, id: string, change: PendingChange | null): void {
	db.update(database)
		.set({ pending: change ? JSON.stringify(change) : null })
		.where(eq(database.id, id))
		.run();
}

/** Whether the database takes a sign-in with these names and this password. */
async function takes(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser' | 'containerName'>,
	password: string
): Promise<boolean> {
	if (fake()) return true;
	const { cmd, env } = connectionTestCommand(row, { password });
	const r = await a
		.call(
			'docker.exec',
			{ id: row.containerName, cmd, env, timeoutMs: 15_000 },
			{ timeoutMs: 30_000 }
		)
		.catch(() => null);
	return r?.exitCode === 0;
}

/**
 * Settles a change that was cut: the record gets what the database takes (the names and password
 * of before, or those the change was turning it into). With a database that answers to neither (it
 * is down) the question stays open until it is asked again. Returns the record as it is afterwards.
 */
export async function settlePending(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike } = {}
): Promise<DatabaseRow> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const change = pendingOf(row);
	if (!change) return row;
	const before = secretsOf(row).password;
	const after = change.passwordEnc ? decryptSecret(change.passwordEnc) : before;
	const turned = {
		...row,
		...('dbName' in change ? { dbName: change.dbName ?? null } : {}),
		...('dbUser' in change ? { dbUser: change.dbUser ?? null } : {})
	};
	let set: Partial<DatabaseRow> | null = null;
	if (await takes(a, turned, after))
		set = {
			dbName: turned.dbName,
			dbUser: turned.dbUser,
			...(change.passwordEnc ? { passwordEnc: change.passwordEnc } : {})
		};
	else if (await takes(a, row, before)) set = {};
	if (!set) return row;
	db.update(database)
		.set({ ...set, pending: null, updatedAt: new Date().toISOString() })
		.where(eq(database.id, row.id))
		.run();
	log.info({ database: row.id, kept: Object.keys(set).length === 0 }, 'database change settled');
	return getDatabase(row.id, db) ?? row;
}

/** At the panel's start: the changes a stop of the panel cut. */
export async function settlePendingDatabases(
	deps: { db?: Db; agent?: AgentLike } = {}
): Promise<number> {
	let n = 0;
	for (const row of listDatabases(deps.db ?? getDb())) {
		if (!row.pending) continue;
		const now = await withDatabase(row.id, () => settlePending(row, deps)).catch(() => row);
		if (!now.pending) n++;
	}
	return n;
}

/**
 * Applies a settings patch as a job: SQL renames inside the running container, then (when the
 * port or an identifier changed) the container is recreated on the same volume with the new
 * environment and health check, and the row is updated last.
 */
export function updateDatabase(
	row: DatabaseRow,
	patch: DatabasePatch,
	/** `busy`: ports something else on the server listens on (`busyDbPorts`). */
	deps: { db?: Db; agent?: AgentLike; busy?: readonly number[] } = {}
): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const { next, renames, rebuild } = applyPatch(row, patch, [
		...recordedPorts(db),
		...(deps.busy ?? [])
	]);
	// A port it is about to be given is the record's from now on, not from the end of the job: a
	// database made meanwhile got the same one, and one of the two stopped half way.
	const reserved = next.port !== null && next.port !== row.port;
	const giveBack = (): void => {
		if (reserved) db.update(database).set({ port: row.port }).where(eq(database.id, row.id)).run();
	};
	if (reserved) db.update(database).set({ port: next.port }).where(eq(database.id, row.id)).run();
	return guardedStart(giveBack, () => updateJob(db, a, row, next, renames, rebuild, giveBack));
}

/** Starts a job; when it cannot even start, what was set aside for it is given back. */
function guardedStart(giveBack: () => void, start: () => Job): Job {
	try {
		return start();
	} catch (e) {
		giveBack();
		throw e;
	}
}

function updateJob(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	next: DatabaseRow,
	renames: boolean,
	rebuild: boolean,
	giveBack: () => void
): Job {
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const secrets = secretsOf(row);
			let named = row;
			if (renames) {
				const temp = generatePassword();
				setPending(db, row.id, { dbName: next.dbName, dbUser: next.dbUser });
				try {
					await runSteps(a, row, renameCommands(row, next, secrets, temp), emit);
				} catch (e) {
					// back to the names of before, as far as it got; what could not be told is asked
					// of the database itself
					giveBack();
					emit('== back to the names of before');
					await runSteps(a, row, renameCommands(next, row, secrets, temp), emit).then(
						() => setPending(db, row.id, null),
						() =>
							settlePending(
								{
									...row,
									pending: JSON.stringify({ dbName: next.dbName, dbUser: next.dbUser })
								},
								{ db, agent: a }
							)
					);
					throw e;
				}
				// the server has the new names: the record follows at once, whatever comes after
				named = { ...row, dbName: next.dbName, dbUser: next.dbUser };
				db.update(database)
					.set({ dbName: next.dbName, dbUser: next.dbUser, pending: null })
					.where(eq(database.id, row.id))
					.run();
			}
			if (rebuild)
				await recreateContainer(db, a, named, next, secrets, emit).catch((e: unknown) => {
					// the container of before is back on the port of before
					giveBack();
					throw e;
				});
			db.update(database)
				.set({
					name: next.name,
					dbName: next.dbName,
					dbUser: next.dbUser,
					port: next.port,
					memoryMb: next.memoryMb,
					updatedAt: next.updatedAt
				})
				.where(eq(database.id, row.id))
				.run();
			emit('== done');
			return { ok: true, port: next.port };
		},
		{ exclusive: true }
	);
}

/** Where the image of the database, which is here already, keeps its data. */
export async function dataPathIn(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine' | 'image'>,
	runs: string | null = null
): Promise<string> {
	if (row.engine !== 'postgres') return dataPathOf(row.engine, []);
	const { env = [] } = await a.call(
		'docker.image.config',
		{ image: row.image, local: true },
		{ timeoutMs: 45_000 }
	);
	const major = pgMajorOf(env);
	// another major starts an empty cluster beside the old one: the data moves through a dump
	if (runs !== null && major !== null && major !== runs)
		throw new Error(m.db_error_major({ from: runs, to: major }));
	return dataPathOf(row.engine, env);
}

/**
 * The volume mounted where the data is. Databases made before 1.33.1 from PostgreSQL 17 or older
 * have it in an unnamed volume beside the one of the panel; from then on that one is theirs.
 */
export const dataVolume = (
	mounts: readonly { type: string; source: string; destination: string }[],
	path: string
): string | null =>
	mounts.find((x) => x.type === 'volume' && x.destination === path)?.source ?? null;

/**
 * The record of a database with the volume its data really is in. Read from its container, so it
 * has to be asked while that one is there: once the container is gone nothing names an unnamed
 * volume any more. Audit 2026-12-23: only a rebuild from the panel put the record right; a restore
 * or a deletion went by the record, and left the data of such a database behind or without it.
 */
export async function withDataVolume(
	row: DatabaseRow,
	a: AgentLike = agent,
	db: Db = getDb()
): Promise<DatabaseRow> {
	if (fake()) return row;
	const current = await containerNamed(a, row.containerName);
	if (!current) return row;
	const volume = dataVolume(current.mounts, dataPathOf(row.engine, current.imageEnv));
	if (volume === null || volume === row.volume) return row;
	log.warn(
		{ database: row.id, volume, was: row.volume },
		'database: the record named another volume'
	);
	db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	return { ...row, volume };
}

/** Panel start: every record names the volume its data is in; returns how many were put right. */
export async function syncDataVolumes(a: AgentLike = agent, db: Db = getDb()): Promise<number> {
	let fixed = 0;
	for (const row of listDatabases(db)) {
		const now = await withDataVolume(row, a, db).catch(() => row);
		if (now.volume !== row.volume) fixed++;
	}
	return fixed;
}

/**
 * Replaces the container on the same volume with the environment and command `next` and `secrets`
 * call for (a short outage): used when identifiers, the port or a key/value store's password change.
 */
async function recreateContainer(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	next: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	emit: (line: string) => void,
	/**
	 * `volume`: the data is put on this one, which is written to the record once it runs there.
	 * `newImage`: the image the tag names now is wanted (an update); otherwise the container is made
	 * from the very image it runs.
	 */
	opts: { appendonly?: boolean; volume?: string; newImage?: boolean } = {}
): Promise<string> {
	emit(`== recreating ${row.containerName}`);
	if (fake()) {
		fakeRemoveManaged(row.containerName, null);
		fakeAddManaged({
			name: next.containerName,
			image: next.image,
			volume: next.volume,
			port: next.port,
			containerPort: ENGINES[next.engine].port,
			labels: { 'atc.database': next.id, 'atc.engine': next.engine }
		});
		return row.volume;
	}
	const current = await a.call(
		'docker.container.inspect',
		{ id: row.containerName },
		{ timeoutMs: 20_000 }
	);
	const path = await dataPathIn(a, next, pgMajorOf(current.imageEnv ?? []));
	const had = dataVolume(current.mounts ?? [], path) ?? next.volume;
	const volume = opts.volume ?? had;
	if (!opts.volume && volume !== next.volume) {
		emit(`-- the data is in the volume ${volume}; it stays there`);
		db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	}
	// A change of port, of names or of the password is no update. The tag may name a newer image by
	// now (pulled for another stack, or by an update that failed at its dump): made from the tag, the
	// database would start on that one without a dump, and MariaDB upgrades its files by itself
	// (audit 2026-12-23).
	let image: string | undefined;
	if (!opts.newImage && current.imageId) {
		const tagged = await a
			.call('docker.image.config', { image: next.image, local: true }, { timeoutMs: 20_000 })
			.then(
				(c) => c.id ?? null,
				() => null
			);
		if (tagged !== current.imageId) {
			image = current.imageId;
			emit(`-- ${next.image} names another image by now; the one in use stays`);
		}
	}
	const create = () =>
		createContainerOf(a, { ...next, volume }, secrets, path, {
			appendonly: opts.appendonly,
			image
		});
	const r = await swapContainer(
		a,
		{ name: row.containerName, state: current.state },
		create,
		emit,
		{
			db
		}
	);
	if (opts.volume) db.update(database).set({ volume }).where(eq(database.id, row.id)).run();
	emit(`started ${next.containerName} (${r.id})`);
	return had;
}

/** What every data directory of the engine has, below the volume; null when it can be empty. */
function dataMark(
	row: Pick<DatabaseRow, 'engine'>,
	path: string,
	major: string | null
): string | null {
	if (row.engine === 'mariadb') return MYSQL_MARK;
	if (row.engine !== 'postgres') return null;
	return pgMark(path, major);
}

/**
 * Makes the container of a database again after somebody removed it: the data is in its volume. With
 * the volume gone or empty nothing is made, since an empty database would look like a working one.
 */
export function rebuildDatabase(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; waitMs?: number; containers?: typeof listContainers } = {}
): Job {
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			const all = await (deps.containers ?? listContainers)(true);
			if (all.some((c) => c.name === row.containerName)) throw new Error(m.db_error_not_lost());
			// never set up (its image did not come): there is no data to look for, it is tried again
			if (fake() || !row.made) {
				await follow(provisionDatabase(row, deps), emit);
				return { ok: true };
			}
			const { volumes } = await a.call('docker.volumes', {}, { timeoutMs: 60_000 });
			const volume = volumes.find((v) => v.name === row.volume);
			if (!volume) throw new Error(m.db_error_volume_gone({ volume: row.volume }));
			await pullWithProgress(a, row.image, emit);
			const { env = [] } = await a.call(
				'docker.image.config',
				{ image: row.image, local: true },
				{ timeoutMs: 45_000 }
			);
			const mark = dataMark(row, dataPathOf(row.engine, env), pgMajorOf(env));
			if (mark !== null)
				await a
					.call('fs.stat', { path: `${volume.mountpoint}/${mark}` }, { timeoutMs: 20_000 })
					.catch((e: unknown) => {
						throw new Error(m.db_error_volume_empty({ volume: row.volume }), { cause: e });
					});
			await follow(provisionDatabase(row, deps), emit);
			return { ok: true };
		},
		{ exclusive: true }
	);
}

const HEALTH_TRIES = 180;
/** Waits until the health check of the database's container passes; false when it never does. */
export async function answers(
	row: Pick<DatabaseRow, 'containerName'>,
	a: AgentLike = agent,
	waitMs = 1000
): Promise<boolean> {
	if (fake()) return true;
	for (let i = 0; i < HEALTH_TRIES; i++) {
		const { health } = await a.call(
			'docker.container.inspect',
			{ id: row.containerName },
			{ timeoutMs: 20_000 }
		);
		if (health === 'healthy') return true;
		await sleep(waitMs);
	}
	return false;
}

/**
 * Pulls the image again and, when it changed, recreates the container from it on the same volume.
 * A dump is taken first: a newer engine may rewrite its files so that the old one cannot read them.
 */
export function upgradeDatabase(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; containers?: typeof listContainers; waitMs?: number } = {}
): Job {
	const a = deps.agent ?? agent;
	const own = async () =>
		(await (deps.containers ?? listContainers)(true)).find((c) => c.name === row.containerName);
	return databaseJob(
		row.id,
		'alone',
		updateJobKind(row.id),
		async (emit) => {
			if (fake()) emit(`pulling ${row.image}`);
			else await pullWithProgress(a, row.image, emit);
			const current = await own();
			if (!current) throw new Error(`${row.containerName} not found`);
			if (!current.imageUpdate) {
				emit('== already up to date');
				return { ok: true, changed: false };
			}
			if (current.state !== 'running')
				throw new Error('start the database first: a dump is needed');
			emit('== dump before the update');
			const dump = dumpDatabase(row, { db: deps.db, agent: deps.agent });
			await settled(dump.id, 24 * 60 * 60_000);
			if (dump.status !== 'ok')
				throw new Error(`nothing was changed, the dump failed: ${dump.error}`);
			const { path } = dump.result as { path: string };
			emit(path);
			await recreateContainer(deps.db ?? getDb(), a, row, row, secretsOf(row), emit, {
				newImage: true
			});
			if (fake()) return { ok: true, changed: true };
			emit('== waiting until it answers');
			if (!(await answers(row, a, deps.waitMs)))
				throw new Error(`the new version does not answer; the dump taken before it: ${path}`);
			emit('== done');
			return { ok: true, changed: true };
		},
		{ exclusive: true }
	);
}

/** The SQL that sets the application user's password (postgres, mariadb); key/value stores have none. */
export function passwordCommands(
	row: Pick<DatabaseRow, 'engine' | 'dbUser'>,
	secrets: { password: string; rootPassword: string | null },
	newPassword: string
): DbStep[] {
	if (row.engine === 'postgres') {
		const user = row.dbUser ?? 'postgres';
		return [
			{
				cmd: [
					'psql',
					'-v',
					'ON_ERROR_STOP=1',
					'-U',
					user,
					'-d',
					'postgres',
					'-c',
					`ALTER ROLE "${user}" PASSWORD '${newPassword}'`
				],
				env: [`PGPASSWORD=${secrets.password}`],
				label: `set password of role ${user}`
			}
		];
	}
	if (row.engine === 'mariadb') {
		const user = row.dbUser ?? 'app';
		return [
			{
				cmd: ['mariadb', '-uroot', '-e', `ALTER USER '${user}'@'%' IDENTIFIED BY '${newPassword}'`],
				env: [`MYSQL_PWD=${secrets.rootPassword ?? secrets.password}`],
				label: `set password of user ${user}`
			}
		];
	}
	return [];
}

/**
 * Gives the database a new random password as a job: SQL inside the running container for the
 * engines with users, a container recreation with the new `--requirepass` for redis/valkey. The
 * stored secret is replaced last, so a failed step leaves the old password valid.
 */
export function rotatePassword(row: DatabaseRow, deps: { db?: Db; agent?: AgentLike } = {}): Job {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	return databaseJob(
		row.id,
		'alone',
		passwordJobKind(row.id),
		async (emit) => {
			const secrets = secretsOf(row);
			const password = generatePassword();
			const steps = passwordCommands(row, secrets, password);
			// SQL needs a server that answers; without one nothing could say afterwards which password holds
			if (steps.length > 0 && !fake()) {
				const now = await a.call(
					'docker.container.inspect',
					{ id: row.containerName },
					{ timeoutMs: 20_000 }
				);
				if (now.state !== 'running') throw new Error(m.db_error_password_stopped());
			}
			const passwordEnc = encryptSecret(password);
			// kept before the database has it: a panel that stops right after still knows it
			setPending(db, row.id, { passwordEnc });
			try {
				await runSteps(a, row, steps, emit);
				if (steps.length === 0)
					await recreateContainer(db, a, row, row, { ...secrets, password }, emit);
			} catch (e) {
				// a step that ran out of time may have changed it all the same: the database is asked
				await settlePending({ ...row, pending: JSON.stringify({ passwordEnc }) }, { db, agent: a });
				throw e;
			}
			db.update(database)
				.set({
					passwordEnc,
					pending: null,
					updatedAt: new Date().toISOString()
				})
				.where(eq(database.id, row.id))
				.run();
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** Only the label changed: no container work, written at once. */
export function renameDatabase(row: DatabaseRow, name: string, db: Db = getDb()): void {
	db.update(database)
		.set({ name, updatedAt: new Date().toISOString() })
		.where(eq(database.id, row.id))
		.run();
}

/**
 * Removes the container, the volume and the record. What Docker says it does not have is gone; any
 * other answer keeps the record. With both failures passed over, a Docker that did not answer left
 * the container behind: it started again later, held its port, and was listed nowhere (audit
 * 2026-12-26). `forget` gives the record up all the same. `dumps`: its backups go too, last, so a
 * database that could not be removed keeps them.
 */
export async function destroyDatabase(
	row: DatabaseRow,
	opts: { removeVolume: boolean; forget?: boolean; dumps?: boolean },
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	if (fake()) fakeRemoveManaged(row.containerName, opts.removeVolume ? row.volume : null);
	else {
		// asked before the container goes: afterwards nothing says where its data was
		const failed = (e: unknown): void => {
			if (opts.forget || (e instanceof AgentError && e.code === 'not_found')) return;
			throw new Error(m.db_error_delete({ why: errMessage(e) }), { cause: e });
		};
		if (opts.removeVolume)
			row = await withDataVolume(row, a, db).catch((e: unknown) => (failed(e), row));
		await a
			.call(
				'docker.container.action',
				{ id: row.containerName, action: 'remove', timeoutSec: 10 },
				{ timeoutMs: 120_000 }
			)
			.catch(failed);
		if (opts.removeVolume)
			await a
				.call('docker.volume.remove', { name: row.volume }, { timeoutMs: 60_000 })
				.catch(failed);
	}
	if (opts.dumps) for (const dump of listDumps(row.id, 10_000, db)) await deleteDump(dump, db, a);
	deleteDatabaseRow(row.id, db);
}

// ---- dumps -------------------------------------------------------------------------------------
export function dumpPath(
	row: Pick<DatabaseRow, 'id' | 'engine' | 'dbName' | 'dbUser'>,
	ext: string,
	now = new Date(),
	auto?: AutoDump
): string {
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	return `${DUMPS_DIR()}/${row.id}/${auto ? `${auto}-` : ''}${stamp}.${ext}`;
}

export function dumpDatabase(
	row: DatabaseRow,
	/** `auto`: taken by the panel itself; only the newest few of each reason are kept. */
	deps: { db?: Db; agent?: AgentLike; now?: () => Date; auto?: AutoDump } = {}
): Job {
	return databaseJob(row.id, 'shared', dumpJobKind(row.id), (emit) => takeDump(row, deps, emit), {
		exclusive: true
	});
}

/** One dump of a database, written down from its start; the file of one that fails is removed. */
async function takeDump(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; now?: () => Date; auto?: AutoDump },
	emit: (line: string) => void
): Promise<{ id: number; path: string; bytes: number }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const now = deps.now ?? (() => new Date());
	const { cmd, env, ext } = dumpCommand(row, secretsOf(row));
	// Never the file of another dump: the name says the second, and the copy saved before a load
	// is taken in the second the dump it loads was made in (found by the real test: it wrote over
	// the very file that was about to be loaded).
	const taken = new Set(
		db
			.select({ path: dbDump.path })
			.from(dbDump)
			.where(eq(dbDump.databaseId, row.id))
			.all()
			.map((d) => d.path)
	);
	const first = dumpPath(row, ext, now(), deps.auto);
	let path = first;
	for (let n = 2; taken.has(path); n++) path = first.replace(/(\.[^./]+)$/, `-${n}$1`);
	const [inserted] = db
		.insert(dbDump)
		.values({ databaseId: row.id, path, status: 'running', createdAt: now().toISOString() })
		.returning({ id: dbDump.id })
		.all();
	const dumpId = inserted.id;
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
				{ id: row.containerName, cmd, env, stdoutFile: path, timeoutMs: UNLIMITED_MS },
				{
					timeoutMs: UNLIMITED_MS,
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
		if (deps.auto) {
			const gone = await pruneAutoDumps(row.id, deps.auto, { db, agent: a });
			if (gone > 0) emit(`== ${gone} older dumps the panel took by itself removed`);
		}
		return { id: dumpId, path, bytes };
	} catch (e) {
		const msg = errMessage(e);
		db.update(dbDump)
			.set({ status: 'failed', error: msg, finishedAt: now().toISOString() })
			.where(eq(dbDump.id, dumpId))
			.run();
		if (!fake())
			await a.call('fs.delete', { paths: [path], recursive: false }).catch(() => undefined);
		throw e;
	}
}

/**
 * Whether a dump loads all or nothing, so that a load that fails leaves the database as it was:
 * PostgreSQL's own format and plain SQL do (one transaction), a key/value file is loaded into a
 * copy. A dump of a whole PostgreSQL server drops and makes databases, which no transaction holds,
 * and MariaDB ends a transaction at every table it makes.
 */
export async function loadsWhole(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine'>,
	dump: Pick<DumpRow, 'path'>
): Promise<boolean> {
	if (row.engine === 'mariadb') return false;
	if (row.engine !== 'postgres') return true;
	const head = await a.call('fs.read', { path: dump.path, maxBytes: 2048 });
	if (!head.binary) return !head.content.includes('database cluster dump');
	// a compressed file does not say what is in it
	return Buffer.from(head.content, 'base64').subarray(0, 5).toString('latin1') === 'PGDMP';
}

export function restoreDatabase(
	row: DatabaseRow,
	dump: DumpRow,
	/**
	 * `scratch`: the database holds nothing yet (it was made for this load), so a key/value file is
	 * loaded on the volume it has; one in use is loaded into a copy first.
	 */
	deps: {
		db?: Db;
		agent?: AgentLike;
		scratch?: boolean;
		/** False: load a dump that cannot be taken back without saving what is there first. */
		safety?: boolean;
		now?: () => Date;
	} = {}
): Job {
	const a = deps.agent ?? agent;
	const secrets = secretsOf(row);
	const rc = restoreCommand(row, secrets, isUploaded(dump));
	return databaseJob(
		row.id,
		'alone',
		restoreJobKind(row.id),
		async (emit) => {
			if (!rc) {
				await (deps.scratch ? loadRdbInPlace : restoreRdb)(
					deps.db ?? getDb(),
					a,
					row,
					secrets,
					dump,
					emit
				);
				emit('== done');
				return { ok: true };
			}
			// A load that cannot be taken back as a whole, or a file from elsewhere (it may hold one
			// table, and takes the place of all): what is there now is saved first, and without that
			// copy nothing is loaded. Audit 2026-12-23: the window only advised it.
			const checked = deps.scratch || deps.safety === false || fake();
			if (!checked && (isUploaded(dump) || !(await loadsWhole(a, row, dump)))) {
				emit('== saving the database as it is first');
				try {
					const kept = await takeDump(row, { ...deps, auto: 'load' }, emit);
					emit(`== saved as ${kept.path}`);
				} catch (e) {
					throw new Error(m.db_error_safety_dump({ why: errMessage(e) }), { cause: e });
				}
			}
			emit(`$ load ${dump.path} into ${row.containerName}`);
			if (fake()) return { ok: true };
			const r = await a
				.call(
					'docker.exec',
					{
						id: row.containerName,
						cmd: rc.cmd,
						env: rc.env,
						stdinFile: dump.path,
						gunzip: true,
						timeoutMs: UNLIMITED_MS
					},
					{
						timeoutMs: UNLIMITED_MS,
						onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
					}
				)
				.catch((e: unknown) => {
					// the disk guard refused it or stopped it: say what state the database is in
					if (e instanceof AgentError && e.code === 'no_space')
						emit(
							'== no room on the disk: a load that had begun was stopped in the middle, and the database may hold only part of the dump. Make room, then load the dump again.'
						);
					throw e;
				});
			if (r.exitCode !== 0) throw new Error(`restore exited with ${r.exitCode}`);
			emit('== done');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

export const copyJobKind = (id: string) => `db.copy:${id}`;

/**
 * Loads a dump into a new database next to the one it came from: same engine and inner names
 * (a MariaDB dump names its database), its own container, volume, port and password. The source is
 * never touched. When the load fails the new database stays, to look at or delete.
 */
export function restoreToNewDatabase(
	source: DatabaseRow,
	dump: DumpRow,
	name: string,
	deps: { agent?: AgentLike; db?: Db; waitMs?: number; version?: string } = {}
): { row: DatabaseRow; job: Job } {
	const db = deps.db ?? getDb();
	const made = createDatabase(
		{
			name,
			engine: source.engine,
			dbName: source.dbName ?? undefined,
			dbUser: source.dbUser ?? undefined,
			expose: source.port !== null
		},
		db
	);
	// the exact image of the source unless another version was asked for
	const image =
		deps.version && deps.version !== imageVersion(source.image)
			? `${engineRepo(source.engine)}:${deps.version}`
			: source.image;
	db.update(database).set({ image }).where(eq(database.id, made.id)).run();
	const row = { ...made, image };
	try {
		const job = databaseJob(
			row.id,
			'alone',
			copyJobKind(row.id),
			async (emit) => {
				await follow(provisionDatabase(row, deps), emit);
				emit(`== load the backup into ${row.name}`);
				await follow(restoreDatabase(row, dump, { ...deps, scratch: true }), emit);
				return { ok: true };
			},
			{ exclusive: true }
		);
		return { row, job };
	} catch (err) {
		deleteDatabaseRow(row.id, db);
		throw err;
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The commands a restore of a key/value store sends to the server in the container `name`. */
function rdbServer(
	a: AgentLike,
	row: Pick<DatabaseRow, 'engine'>,
	name: string,
	secrets: { password: string },
	emit: (line: string) => void
) {
	const bin = row.engine === 'redis' ? 'redis-cli' : 'valkey-cli';
	const cli = `${bin} --no-auth-warning`;
	const dataPath = ENGINES[row.engine].dataPath;
	const env = [`REDISCLI_AUTH=${secrets.password}`];
	const exec = async (
		label: string | null,
		cmd: string[],
		stdinFile?: string,
		quiet = false
	): Promise<string[]> => {
		if (label) emit(`== ${label}`);
		if (fake())
			return [
				'PONG',
				'aof_enabled:1',
				'aof_rewrite_in_progress:0',
				'aof_rewrite_scheduled:0',
				'aof_last_bgrewrite_status:ok'
			];
		const lines: string[] = [];
		const r = await a.call(
			'docker.exec',
			{ id: name, cmd, env, stdinFile, timeoutMs: UNLIMITED_MS },
			{
				timeoutMs: UNLIMITED_MS,
				onEvent: (e, d) => {
					if (e !== 'log') return;
					const line = String((d as { line: string }).line);
					lines.push(line);
					if (!quiet) emit(line);
				}
			}
		);
		if (r.exitCode !== 0) throw new Error(`${label ?? cmd.join(' ')}: exited with ${r.exitCode}`);
		return lines;
	};
	return {
		/** Nothing is written from here on, and the file is put where the next start reads it. */
		put: async (file: string) => {
			await exec('disable appendonly and save points', [
				'sh',
				'-c',
				`${cli} CONFIG SET appendonly no && ${cli} CONFIG SET save ""`
			]);
			await exec(
				`write ${dataPath}/dump.rdb from ${file}`,
				['sh', '-c', rdbRestoreScript(dataPath)],
				file
			);
		},
		/** Waits until the server answers; gives up at once when its container keeps ending. */
		up: async (why: string) => {
			for (let i = 0; ; i++) {
				const pong = await exec(null, [bin, '--no-auth-warning', 'PING'], undefined, true).catch(
					() => []
				);
				if (pong.some((l) => l.includes('PONG'))) return;
				// a server that ended over the file is started again and again: no use waiting a minute
				const state = i >= 5 && !fake() ? (await containerNamed(a, name))?.state : 'running';
				if (i >= 60 || (state !== 'running' && state !== 'created')) throw new Error(why);
				await sleep(1000);
			}
		},
		/** Turns AOF on again and waits until what was loaded is written to it. */
		persist: async () => {
			await exec('re-enable appendonly', [
				bin,
				'--no-auth-warning',
				'CONFIG',
				'SET',
				'appendonly',
				'yes'
			]);
			for (let i = 0; ; i++) {
				const info = await exec(
					null,
					[bin, '--no-auth-warning', 'INFO', 'persistence'],
					undefined,
					true
				);
				const has = (text: string) => info.some((l) => l.startsWith(text));
				if (
					has('aof_enabled:1') &&
					has('aof_rewrite_in_progress:0') &&
					has('aof_rewrite_scheduled:0')
				) {
					if (!has('aof_last_bgrewrite_status:ok'))
						throw new Error('AOF rewrite after the restore failed');
					return;
				}
				if (i >= 600) throw new Error('AOF rewrite after the restore did not finish');
				await sleep(1000);
			}
		}
	};
}

/**
 * Redis/Valkey read dump.rdb only when AOF is off, and rewrite their files on shutdown. So: stop
 * them from writing, swap the file, start once without AOF (loads the RDB), turn AOF back on and
 * wait for its rewrite, then come back to the normal command line. On the volume the server has:
 * only for one that holds nothing yet (a copy being made, a version change, a restore from a
 * backup into a new volume).
 */
async function loadRdbInPlace(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	dump: DumpRow,
	emit: (line: string) => void
): Promise<void> {
	const server = rdbServer(a, row, row.containerName, secrets, emit);
	await server.put(dump.path);
	await recreateContainer(db, a, row, row, secrets, emit, { appendonly: false });
	emit('== waiting for the server');
	await server.up('server did not come back after the restore');
	await server.persist();
	await recreateContainer(db, a, row, row, secrets, emit);
}

/** Marks the copy a key/value store is loaded into before it takes the place of the one in use. */
export const RDB_RESTORE_LABEL = 'atc.database.restoring';

/**
 * Removes the copies a restore of a key/value store left when the panel ended in the middle of it,
 * with their volumes: the database in use was never touched by them. `id`: of one database only.
 */
export async function sweepRdbRestores(a: AgentLike = agent, id?: string): Promise<number> {
	if (fake()) return 0;
	const { containers } = await a.call(
		'docker.containers',
		{ all: true, managed: false },
		{ timeoutMs: 20_000 }
	);
	let removed = 0;
	for (const c of containers) {
		const of = c.labels[RDB_RESTORE_LABEL];
		if (!of || (id && of !== id)) continue;
		const detail = await containerNamed(a, c.name);
		for (const action of ['stop', 'remove'] as const)
			await a
				.call(
					'docker.container.action',
					{ id: c.name, action, timeoutSec: 30 },
					{ timeoutMs: 120_000 }
				)
				.catch(() => undefined);
		for (const mount of detail?.mounts ?? [])
			if (mount.type === 'volume' && mount.source.startsWith(`${volumeFor(of)}-`))
				await a
					.call('docker.volume.remove', { name: mount.source }, { timeoutMs: 60_000 })
					.catch(() => undefined);
		removed++;
	}
	return removed;
}

/**
 * A file loaded into a key/value store that is in use. It goes into a copy of the server on a new
 * volume first (see `loadRdbInPlace` for the steps); only when the copy read it and wrote its AOF
 * does the database move to that volume (one short outage), and the old volume goes after that.
 * Audit 2026-12-23: this ran on the volume in use, where a file that did not load, or a panel that
 * ended between the steps, left the old keys deleted or the server without persistence.
 */
async function restoreRdb(
	db: Db,
	a: AgentLike,
	row: DatabaseRow,
	secrets: { password: string; rootPassword: string | null },
	dump: DumpRow,
	emit: (line: string) => void
): Promise<void> {
	// the stand-in has no volumes to tell apart
	if (fake()) return loadRdbInPlace(db, a, row, secrets, dump, emit);
	const copy: DatabaseRow = {
		...row,
		containerName: `${row.containerName}-restoring`,
		volume: `${volumeFor(row.id)}-${Date.now().toString(36)}`,
		// reached by nobody but this restore
		port: null
	};
	const server = rdbServer(a, row, copy.containerName, secrets, emit);
	const act = (action: 'stop' | 'remove' | 'restart') =>
		a.call(
			'docker.container.action',
			{ id: copy.containerName, action, timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	const dropVolume = (name: string) =>
		a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch(() => undefined);
	try {
		// what an earlier try that was cut short left
		await sweepRdbRestores(a, row.id);
		emit(`== a copy of ${row.name} on the new volume ${copy.volume}`);
		await createContainerOf(a, copy, secrets, ENGINES[row.engine].dataPath, {
			appendonly: false,
			labels: { [RDB_RESTORE_LABEL]: row.id }
		});
		await server.up('the copy of the server did not start');
		await server.put(dump.path);
		// it does not save when it stops (told so above) and reads the file when it starts
		await act('restart');
		emit('== waiting for the server');
		await server.up(
			'the server did not come up with this file; the database in use was not changed'
		);
		await server.persist();
		// stopped in its own time: what it holds is in the volume, which stays
		await act('stop');
		await act('remove');
		// only now is the database in use touched; a container that does not start there brings
		// the old one back on its own volume
		const old = await recreateContainer(db, a, row, row, secrets, emit, { volume: copy.volume });
		if (old !== copy.volume) await dropVolume(old);
	} catch (err) {
		await act('stop').catch(() => undefined);
		await act('remove').catch(() => undefined);
		// in use only when the database moved to it, and then the engine refuses to remove it
		await dropVolume(copy.volume);
		throw err;
	}
}

export async function deleteDump(
	dump: DumpRow,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	// the record goes only with its file: a dump the disk or the agent kept stays listed
	if (!fake()) await removeGone(a, dump.path, { recursive: false });
	db.delete(dbDump).where(eq(dbDump.id, dump.id)).run();
}

/**
 * What "test the connection" runs inside the container: a login over TCP with the user an app
 * uses, so a wrong password fails as it would for the app. PostgreSQL is asked under the container's
 * own address: its image lets everybody in on the socket and on 127.0.0.1, whatever the password
 * (audit 2026-12-26). The password goes in the environment, never in argv.
 */
export function connectionTestCommand(
	row: Pick<DatabaseRow, 'engine' | 'dbName' | 'dbUser'>,
	secrets: { password: string }
): { cmd: string[]; env: string[] } {
	switch (row.engine) {
		case 'postgres':
			return {
				cmd: [
					'sh',
					'-c',
					'exec psql -h "$(hostname)" -U "$1" -d "$2" -tAc "select 1"',
					'test',
					row.dbUser ?? 'postgres',
					row.dbName ?? row.dbUser ?? 'postgres'
				],
				env: [`PGPASSWORD=${secrets.password}`]
			};
		case 'mariadb':
			return {
				cmd: [
					'mariadb',
					'-h127.0.0.1',
					`-u${row.dbUser ?? 'root'}`,
					'-e',
					'select 1',
					row.dbName ?? 'app'
				],
				env: [`MYSQL_PWD=${secrets.password}`]
			};
		case 'redis':
		case 'valkey': {
			const bin = row.engine === 'redis' ? 'redis-cli' : 'valkey-cli';
			return {
				cmd: ['sh', '-c', `${bin} --no-auth-warning -h 127.0.0.1 PING | grep -qx PONG`],
				env: [`REDISCLI_AUTH=${secrets.password}`]
			};
		}
	}
}

/** Whether something answers on the loopback port within `ms`. */
export function portAnswers(port: number, ms = 3000): Promise<boolean> {
	return new Promise((resolve) => {
		const s = connect({ host: '127.0.0.1', port });
		const done = (ok: boolean) => {
			s.destroy();
			resolve(ok);
		};
		s.setTimeout(ms, () => done(false));
		s.once('connect', () => done(true));
		s.once('error', () => done(false));
	});
}

export type ConnectionTest = {
	/** The login with the app's user and password worked. */
	login: boolean;
	/** The loopback port host apps use answers; null when the database has none. */
	hostPort: boolean | null;
	/** The client's last words when the login failed (never the password). */
	detail: string | null;
};

/** Tests what an app needs: the login inside the container, and the loopback port when there is one. */
export async function testConnection(
	row: DatabaseRow,
	a: AgentLike = agent
): Promise<ConnectionTest> {
	if (fake()) return { login: true, hostPort: row.port === null ? null : true, detail: null };
	const { cmd, env } = connectionTestCommand(row, secretsOf(row));
	const lines: string[] = [];
	const [r, hostPort] = await Promise.all([
		a
			.call(
				'docker.exec',
				{ id: row.containerName, cmd, env, timeoutMs: 15_000 },
				{
					timeoutMs: 30_000,
					onEvent: (e, d) => {
						if (e === 'log') lines.push(String((d as { line: string }).line));
					}
				}
			)
			.catch((e: unknown) => ({ exitCode: -1, error: errMessage(e) })),
		row.port === null ? Promise.resolve(null) : portAnswers(row.port)
	]);
	const login = r.exitCode === 0;
	const last = 'error' in r ? r.error : (lines.filter((l) => l.trim()).at(-1) ?? null);
	return { login, hostPort, detail: login ? null : (last?.slice(0, 300) ?? null) };
}
