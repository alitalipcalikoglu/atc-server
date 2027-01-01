// The snapshots of a repository and what is taken out of them: listing, restoring files, pulling
// database dumps, forgetting and pruning.
import { agentOf } from '#lib/server/agent/agent-of.js';
import * as m from '#lib/paraglide/messages.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { type BackupRepo, keepsItself } from '#lib/server/backup/backup-repos.js';
import { type Deps, depsOf, progressLines, recorded } from '#lib/server/backup/backup-runs.js';
import { inTurn, repoBusy, repoTurns } from '#lib/server/backup/repo-turn.js';
import { databaseStdin } from '#lib/server/backup/backup-selection.js';
import {
	hasUnchecked,
	letGoOfParts,
	markUnchecked,
	reconcileSets
} from '#lib/server/backup/backup-sets.js';
import { copyName } from '#lib/server/backup/restore-folders.js';
import {
	ListTooBig,
	ListTooLong,
	releaseList,
	SnapshotList
} from '#lib/server/backup/snapshot-list.js';
import { deleteDump, DUMPS_DIR } from '#lib/server/databases/dumps.js';
import type { DatabaseRow, DumpRow } from '#lib/server/databases/types.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { dbDump } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { type Job, startJob } from '#lib/server/platform/jobs.js';
import { resticSnapshot, type ResticSnapshot } from '#lib/shared/agent/ops.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { and, desc, eq, like } from 'drizzle-orm';
import { z } from 'zod';

/**
 * Every snapshot of the repository carrying every tag of `tags`, newest first. Before: the page read
 * `--latest 200`, which is 200 of each host and path (unbounded with a list of parts per backup)
 * and came in one answer; now the agent streams them in pages that each fit a frame. The rows count
 * against the memory all lists share until `releaseList`.
 */
export async function listSnapshots(
	repo: BackupRepo,
	tags: string[] = [],
	deps: Deps = {},
	signal?: AbortSignal,
	/** Without the figures: for a job, which has to work on a huge repository too. */
	lean = false
): Promise<ResticSnapshot[]> {
	const list = await allSnapshots(repo, agentOf(deps), signal, tags, lean);
	return list.sort((a, b) => (a.time === b.time ? 0 : a.time < b.time ? 1 : -1));
}

/**
 * The list for a page. A deletion that ended without anybody knowing what is left is compared with
 * it, unless something works on the repository: a part it just saved would look let go of.
 */
export async function listForPage(repo: BackupRepo, deps: Deps = {}): Promise<ResticSnapshot[]> {
	const db = deps.db ?? getDb();
	// before: a backup that began and ended while the list was read was not seen by looking twice
	// whether one runs; the count of operations tells
	const turn = repoTurns(repo.id);
	const compare = hasUnchecked(repo.id, db) && !repoBusy(repo.id);
	const list = await listSnapshots(repo, [], deps);
	if (compare && repoTurns(repo.id) === turn) reconcileSets(repo.id, list, db);
	return list;
}

/** One snapshot by id or prefix, as the repository has it now; null when it has none. */
export async function findSnapshot(
	repo: BackupRepo,
	id: string,
	deps: Deps = {}
): Promise<ResticSnapshot | null> {
	const r = await agentOf(deps).call(
		'restic.snapshot',
		{ repo: repo.spec, id },
		{ timeoutMs: 600_000 }
	);
	return r.snapshot;
}

export const repoStats = (repo: BackupRepo, deps: Deps = {}) =>
	agentOf(deps).call('restic.stats', { repo: repo.spec }, { timeoutMs: 600_000 });

/** Dumps taken out of snapshots: short snapshot id → the database's backups, newest first. */
export function pulledDumps(db: Db = getDb()): Map<string, DumpRow[]> {
	const idOf = (d: DumpRow) => /\/restic-([0-9a-f]{8})[^/]*$/.exec(d.path)?.[1] ?? '';
	const rows = db
		.select()
		.from(dbDump)
		.where(and(eq(dbDump.status, 'ok'), like(dbDump.path, '%/restic-%')))
		.orderBy(desc(dbDump.id))
		.all();
	return Map.groupBy(
		rows.filter((d) => idOf(d) !== ''),
		idOf
	);
}

/** Forgets the given snapshots and prunes the repository, as a job with a `forget` run record. */
export function forgetSnapshots(
	repo: BackupRepo,
	ids: string[],
	deps: Deps = {},
	/** The job is over, whatever became of it. */
	over: () => void = () => undefined
): Job {
	const { db, a, now } = depsOf(deps);
	if (keepsItself(repo)) throw new Error(m.backup_error_undeletable());
	return startJob(
		'backup.forget',
		async (emit, signal) => {
			const { result: removed } = await inTurn(repo, emit, signal, () =>
				recorded({ db, now, signal }, repo.id, 'forget', 'manual', async () => {
					const gone = new Set<string>();
					let n = 0;
					for (let i = 0; i < ids.length; i += 100) {
						const chunk = ids.slice(i, i + 100);
						emit(`restic forget ${chunk.map((s) => s.slice(0, 8)).join(' ')}`);
						// before the group goes, on the disk: when it ends half done and the repository
						// does not answer either, the record says "not known" until a list is read again
						markUnchecked(repo.id, chunk, db);
						await onDisk(db);
						const r = await a
							.call(
								'restic.forget-snapshots',
								{ repo: repo.spec, snapshots: chunk, prune: i + 100 >= ids.length },
								{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
							)
							.catch(async (e: unknown) => {
								// it may have let go of some of them: the repository says which
								await listSnapshots(repo, [], { db, agent: a }, undefined, true).then(
									(list) => {
										reconcileSets(repo.id, list, db);
										releaseList(list);
									},
									(err: unknown) =>
										log.warn(
											{ err, repo: repo.name },
											'parts of backups not compared after a failure'
										)
								);
								throw e;
							});
						n += r.removed;
						for (const id of chunk) gone.add(id);
						// let go by hand, they are parts of nothing any more, and a backup that lost
						// one is no longer whole. Written with each group: a later one that failed left the
						// backups of the earlier ones marked whole
						letGoOfParts(repo.id, chunk, gone, db);
					}
					return { result: n, record: { log: `removed ${n} snapshots` } };
				})
			).finally(over);
			emit(`removed ${removed} snapshots`);
			return { removed };
		},
		{ exclusive: true, cancellable: true }
	);
}

/** Every snapshot of a repository: the agent sends them in pages (one answer has a size limit). */
export async function allSnapshots(
	repo: BackupRepo,
	a: AgentLike,
	signal?: AbortSignal,
	tags: string[] = [],
	lean = false
): Promise<ResticSnapshot[]> {
	const list = new SnapshotList(lean);
	const page = z.object({ snapshots: z.array(resticSnapshot) });
	const full = new AbortController();
	try {
		const { count } = await a.call(
			'restic.snapshot-list',
			{ repo: repo.spec, tags },
			{
				timeoutMs: 600_000,
				signal: signal ? AbortSignal.any([signal, full.signal]) : full.signal,
				onEvent: (_e, data) => {
					const p = page.safeParse(data);
					if (!p.success || full.signal.aborted) return;
					for (const s of p.data.snapshots) list.add(s);
					try {
						list.book();
					} catch (e) {
						full.abort(e);
					}
				}
			}
		);
		full.signal.throwIfAborted();
		// a page lost on the way would make what it held look let go of
		if (list.rows.length !== count)
			throw new Error(`snapshot list incomplete: ${list.rows.length} of ${count}`);
		return list.done();
	} catch (e) {
		const count = list.rows.length;
		list.drop();
		const why: unknown = full.signal.reason;
		if (!(why instanceof ListTooBig)) throw e;
		if (why.why === 'shared') throw new BusyError(m.backup_error_lists_busy(), { cause: e });
		throw new ListTooLong(
			lean ? m.backup_error_list_beyond({ count }) : m.backup_error_list_too_big({ count }),
			{ cause: e }
		);
	}
}

/**
 * Pulls a database dump out of a snapshot into the dumps folder so the Databases page can restore
 * it. The dumps it replaces go only after the new one is complete.
 */
export function pullDatabaseDump(
	repo: BackupRepo,
	row: DatabaseRow,
	snapshot: string,
	deps: Deps = {},
	replaces: DumpRow[] = []
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.pull-dump',
		async (emit, signal) => {
			const s = databaseStdin(row);
			const ext = s.filename.slice(s.filename.lastIndexOf('.') + 1);
			const outFile = `${DUMPS_DIR()}/${row.id}/restic-${copyName(snapshot, now())}.${ext}`;
			await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
			// Written down before the file begins, like a dump of the Databases page: a panel that
			// ends meanwhile leaves a record the list shows and deletes with its file (before: the path was in the memory of the job only).
			const started = db
				.insert(dbDump)
				.values({
					databaseId: row.id,
					path: outFile,
					status: 'running',
					createdAt: now().toISOString()
				})
				.returning()
				.get();
			let dump: DumpRow | undefined;
			let r: { bytes: number };
			try {
				r = await inTurn(repo, emit, signal, () => {
					emit(`restic dump ${snapshot.slice(0, 8)} ${s.filename} → ${outFile}`);
					return a.call(
						'restic.dump',
						{ repo: repo.spec, snapshot, path: `/${s.filename}`, outFile },
						{ timeoutMs: UNLIMITED_MS, signal }
					);
				});
				dump = db
					.update(dbDump)
					.set({ status: 'ok', size: r.bytes, finishedAt: now().toISOString() })
					.where(eq(dbDump.id, started.id))
					.returning()
					.get();
				// the database was deleted meanwhile, and its records with it
				if (!dump) throw new Error(`${row.name} is no longer there`);
			} catch (e) {
				// half a dump is of no use, and neither is one without a record: nothing would list it
				await a.call('fs.delete', { paths: [outFile], recursive: false }).catch(() => undefined);
				db.delete(dbDump).where(eq(dbDump.id, started.id)).run();
				throw e;
			}
			emit(`dump ready (${r.bytes} bytes)`);
			for (const old of replaces) {
				await deleteDump(old, db, a);
				emit(`deleted ${old.path}`);
			}
			return { databaseId: row.id, dumpId: dump.id, path: outFile, bytes: r.bytes };
		},
		{ exclusive: true, cancellable: true }
	);
}
