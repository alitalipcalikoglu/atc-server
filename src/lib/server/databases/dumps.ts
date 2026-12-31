// Dumps of a managed database: taken, uploaded, listed and removed.
import { basename } from 'node:path';
import { UPLOAD_EXTENSIONS } from '#lib/databases.js';
import { agent } from '#lib/server/agent/client.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { signInTo } from '#lib/server/databases/connection.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { databaseJob, dumpJobKind } from '#lib/server/databases/holds.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import { assertAnswers, DUMP_STALL_MS } from '#lib/server/databases/standstill.js';
import type { AutoDump, DatabaseRow, DumpRow, Engine } from '#lib/server/databases/types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { dbDump } from '#lib/server/db/schema.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { log } from '#lib/server/log.js';
import type { Job } from '#lib/server/platform/jobs.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, count, desc, eq, ne } from 'drizzle-orm';

export const DUMPS_DIR = () => `${config.DATA_DIR}/dumps`;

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
export const isUploaded = (dump: Pick<DumpRow, 'path'>): boolean =>
	basename(dump.path).includes(UPLOADED);
/** Records a dump file that was uploaded (already on disk) as a finished dump. */
export const registerUploadedDump = (
	row: Pick<DatabaseRow, 'id'>,
	path: string,
	size: number,
	db: Db = getDb(),
	now = new Date()
): number => adoptDump(row, path, { size, mtime: now.toISOString() }, db);

/** Records a whole dump file that is on the disk already. */
export function adoptDump(
	row: Pick<DatabaseRow, 'id'>,
	path: string,
	{ size, mtime }: { size: number; mtime: string },
	db: Db
): number {
	const at = new Date(mtime).toISOString();
	return db
		.insert(dbDump)
		.values({ databaseId: row.id, path, size, status: 'ok', createdAt: at, finishedAt: at })
		.returning({ id: dbDump.id })
		.get().id;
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
export async function takeDump(
	row: DatabaseRow,
	deps: { db?: Db; agent?: AgentLike; now?: () => Date; auto?: AutoDump },
	emit: (line: string) => void
): Promise<{ id: number; path: string; bytes: number }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const now = deps.now ?? (() => new Date());
	const { cmd, env, ext } = engineOf(row).dump(row, secretsOf(row));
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
		await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
		await assertAnswers(a, signInTo(row));
		emit(`$ docker exec ${row.containerName} ${cmd.join(' ')} > ${path}`);
		const r = await a.call(
			'docker.exec',
			{
				id: row.containerName,
				cmd,
				env,
				stdoutFile: path,
				timeoutMs: UNLIMITED_MS,
				stallMs: DUMP_STALL_MS
			},
			{
				timeoutMs: UNLIMITED_MS,
				onEvent: (e, d) => e === 'log' && emit(String((d as { line: string }).line))
			}
		);
		if (r.exitCode !== 0) throw new Error(`dump exited with ${r.exitCode}`);
		const { bytes } = r;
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
		await a.call('fs.delete', { paths: [path], recursive: false }).catch(() => undefined);
		throw e;
	}
}

export async function deleteDump(
	dump: DumpRow,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	// the record goes only with its file: a dump the disk or the agent kept stays listed
	await removeGone(a, dump.path, { recursive: false });
	db.delete(dbDump).where(eq(dbDump.id, dump.id)).run();
}
