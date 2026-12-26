// The snapshots of a repository and what is taken out of them: listing, restoring files, pulling
// database dumps, forgetting and pruning. Part of backups.ts, which everything imports.
import * as m from '#lib/paraglide/messages.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { closeArchive, forgetView } from '#lib/server/backup/archive-use.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import type { BackupRunRow } from '#lib/server/backup/backups.js';
import { UNLIMITED_MS, AgentError } from '#lib/shared/agent/protocol.js';
import {
	agentOf,
	RESTORE_DIR,
	SQLITE_COPIES,
	databaseStdin
} from '#lib/server/backup/backup-selection.js';
import { and, eq, like, desc } from 'drizzle-orm';
import { dbDump, backupRun } from '#lib/server/db/schema.js';
import {
	forgetSetParts,
	hasUnchecked,
	letGoOfParts,
	markUnchecked,
	reconcileSets,
	recordSet,
	type SetStatus,
	setsOfRepo,
	getSetStatus
} from '#lib/server/backup/backup-sets.js';
import { formatBytes } from '#lib/format.js';
import { BusyError } from '#lib/server/platform/busy.js';
import {
	ListTooBig,
	ListTooLong,
	releaseList,
	SnapshotList
} from '#lib/server/backup/snapshot-list.js';
import { log } from '#lib/server/log.js';
import { fake } from '#lib/server/fake.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { hostname } from 'node:os';
import { ownHostnames } from '#lib/server/panel/own-hostnames.js';

export { ownHostnames, rememberHostname } from '#lib/server/panel/own-hostnames.js';
import { onDisk } from '#lib/server/db/durable.js';
import { partsOfBackup, PartsLost, sameBackup } from '#lib/server/backup/backup-parts.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import {
	type Deps,
	listRestores,
	depsOf,
	inTurn,
	repoBusy,
	repoTurns,
	recorded,
	progressLines,
	message,
	WARM_TAG
} from '#lib/server/backup/backup-runs.js';
import type { DumpRow, DatabaseRow } from '#lib/server/databases/types.js';
import { DUMPS_DIR, deleteDump } from '#lib/server/databases/dumps.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { type ResticSnapshot, resticSnapshot, type ResticPolicy } from '#lib/shared/agent/ops.js';
import {
	type SetOf,
	manifestOf,
	seriesOf,
	retentionForget
} from '#lib/server/backup/backup-retention.js';
import { z } from 'zod';

/**
 * Every snapshot of the repository carrying every tag of `tags`, newest first. Review: the page read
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
	// review: a backup that began and ended while the list was read was not seen by looking twice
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

const shortId = (snapshot: string): string => snapshot.slice(0, 8);
/** A name of its own for every copy taken out of a snapshot: two never share a file. */
const copyName = (snapshot: string, at: Date): string =>
	`${shortId(snapshot)}-${at.toISOString().replace(/[:.]/g, '-')}`;

/** File snapshots that are restored already: snapshot id → its restores, newest first. */
export function restoredSnapshots(db: Db = getDb()): Map<string, BackupRunRow[]> {
	return Map.groupBy(
		listRestores(db).filter((r) => r.snapshotId !== null),
		(r) => r.snapshotId!
	);
}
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

/**
 * Restores a file snapshot (optionally only some paths) under DATA_DIR/restores/<snapshot>/. The
 * restores it replaces go only after the new one is complete.
 */
export function restoreFiles(
	repo: BackupRepo,
	snapshot: string,
	include: string[],
	deps: Deps = {},
	replaces: BackupRunRow[] = []
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.restore',
		async (emit, signal) => {
			const target = `${RESTORE_DIR()}/${copyName(snapshot, now())}`;
			// under another name while it is written: what a panel that ends meanwhile leaves is
			// known as half a restore by its name, and removed when the panel is back
			const part = `${target}${PART}`;
			const { result } = await inTurn(repo, emit, signal, () =>
				recorded({ db, now, signal }, repo.id, 'restore', 'manual', async () => {
					emit(`restore ${snapshot.slice(0, 8)} → ${target}`);
					const r = await a.call(
						'restic.restore',
						{ repo: repo.spec, snapshot, target: part, include },
						{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
					);
					await a.call('fs.rename', { from: part, to: target, overwrite: false });
					return {
						result: r,
						record: {
							snapshotId: snapshot,
							bytes: r.bytesRestored,
							files: r.filesRestored,
							log: target
						}
					};
				})
			).catch(async (e: unknown) => {
				// half a restore is of no use and nothing would list it
				await a
					.call(
						'fs.delete',
						{ paths: [part, target], recursive: true },
						{ timeoutMs: UNLIMITED_MS }
					)
					.catch(() => undefined);
				throw e;
			});
			emit(`restored ${result.filesRestored} files (${result.bytesRestored} bytes) to ${target}`);
			for (const old of replaces) emit(`deleted ${await deleteRestore(old, { db, agent: a })}`);
			return { ...result, target };
		},
		{ exclusive: true, cancellable: true }
	);
}

/**
 * Removes a finished restore: its directory under DATA_DIR/restores and the run record. The
 * snapshot in the repository is untouched, so the same files can be restored again.
 */
export async function deleteRestore(run: BackupRunRow, deps: Deps = {}): Promise<string> {
	const db = deps.db ?? getDb();
	const dir = run.log?.split('\n')[0] ?? '';
	if (run.kind !== 'restore' || run.status !== 'ok' || !dir.startsWith(`${RESTORE_DIR()}/`))
		throw new Error('not a restore directory');
	return closeArchive(run.id, deps.archiveWaitMs ?? 15_000, async () => {
		// review: only a folder already gone counts as removed; one the disk or the agent kept stays
		// listed, or its space would look freed while it is still taken
		await agentOf(deps)
			.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 600_000 })
			.catch((e: unknown) => {
				if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
			});
		forgetView(run.id);
		db.delete(backupRun).where(eq(backupRun.id, run.id)).run();
		return dir;
	});
}

/** The end of the name of a folder a restore is still writing. */
const PART = '.part';
/** How long a list of parts written for a restore of one item may stay when nothing took it away. */
const MANIFEST_KEPT_MS = 24 * 3_600_000;

/**
 * Panel start and every night: the folder of opened backups against the records. A folder that was
 * still being written when the panel ended is removed; a whole one no record knows (the record was
 * pruned by a release before 1.62.8) gets a record again, so that the list shows it and it can be
 * deleted; a list of parts left by a restore of one item goes after a day. Nothing is touched while
 * a backup is being opened. Audit 2026-12-23.
 */
export async function sweepRestoreFolders(
	deps: Deps = {}
): Promise<{ removed: string[]; adopted: string[] }> {
	const { db, a, now } = depsOf(deps);
	const out = { removed: [] as string[], adopted: [] as string[] };
	if (fake() || runningJob('backup.restore')) return out;
	const listed = await a.call('fs.list', { path: RESTORE_DIR(), hidden: true }).catch(() => null);
	const known = new Set(listRestores(db).map((r) => r.log.split('\n')[0]));
	for (const e of listed?.entries ?? []) {
		const path = `${RESTORE_DIR()}/${e.name}`;
		const old = now().getTime() - Date.parse(e.mtime) > MANIFEST_KEPT_MS;
		const half = e.type === 'dir' && e.name.endsWith(PART);
		if (half || (e.type === 'file' && e.name.startsWith('manifest-') && old)) {
			await a
				.call('fs.delete', { paths: [path], recursive: true }, { timeoutMs: UNLIMITED_MS })
				.then(
					() => void out.removed.push(path),
					(err: unknown) => log.warn({ err, path }, 'backup: a leftover of a restore stays')
				);
		} else if (e.type === 'dir' && !known.has(path)) {
			db.insert(backupRun)
				.values({
					kind: 'restore',
					trigger: 'manual',
					status: 'ok',
					startedAt: e.mtime,
					finishedAt: e.mtime,
					log: path
				})
				.run();
			out.adopted.push(path);
		}
	}
	return out;
}

/** Finished restores still on disk: how many and the bytes under DATA_DIR/restores. */
export async function restoresUsage(
	deps: Deps = {}
): Promise<{ count: number; bytes: number; files: number }> {
	const db = deps.db ?? getDb();
	const count = listRestores(db).length;
	if (count === 0) return { count, bytes: 0, files: 0 };
	const du = await agentOf(deps).call('fs.du', { path: RESTORE_DIR() }, { timeoutMs: 600_000 });
	return { count, bytes: du.bytes, files: du.files };
}

/** Removes every finished restore directory and record (Settings › Maintenance). */
export async function clearRestores(
	deps: Deps = {}
): Promise<{ deleted: number; freedBytes: number }> {
	const db = deps.db ?? getDb();
	const usage = await restoresUsage(deps).catch(() => ({ count: 0, bytes: 0, files: 0 }));
	const runs = listRestores(db);
	let deleted = 0;
	const kept: string[] = [];
	for (const run of runs) {
		try {
			await deleteRestore(run, deps);
			deleted += 1;
		} catch (e) {
			kept.push(message(e));
		}
	}
	// what is really gone from the disk, not what was there before
	const after = await restoresUsage(deps).catch(() => null);
	const freedBytes = after ? Math.max(0, usage.bytes - after.bytes) : 0;
	if (kept.length)
		throw new Error(
			m.maintenance_restores_clear_failed({
				deleted,
				failed: kept.length,
				size: formatBytes(freedBytes),
				error: kept[0]
			})
		);
	return { deleted, freedBytes };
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
						// review: before the group goes, on the disk: when it ends half done and the repository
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
						// review: let go by hand, they are parts of nothing any more, and a backup that lost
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
async function allSnapshots(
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

type Keeping = { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void };
type Kept = { kept: number; removed: number; pruned: boolean };
/** The other names in a list of snapshots, with how many each has; the most first. */
export function otherHosts(
	snapshots: readonly Pick<ResticSnapshot, 'hostname'>[],
	own: ReadonlySet<string>
): { host: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const s of snapshots)
		if (!own.has(s.hostname)) counts.set(s.hostname, (counts.get(s.hostname) ?? 0) + 1);
	return [...counts]
		.map(([host, count]) => ({ host, count }))
		.sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
}

/** Applies the policy (see keepWhole) to every snapshot of the repository. */
export async function keepWholeBackups(
	repo: BackupRepo,
	policy: ResticPolicy,
	prune: boolean,
	o: Keeping
): Promise<Kept> {
	// without the figures: it is what makes a repository too big for the page small again
	const snapshots = await allSnapshots(repo, o.a, o.signal, [], true);
	try {
		return await keepWhole(repo, snapshots, policy, prune, o);
	} finally {
		releaseList(snapshots);
	}
}

/**
 * Applies the policy to whole backups: restic would apply it to each group of snapshots with the
 * same tags, and keep the files of one day and the databases of another. The parts of one backup
 * are the runs this panel recorded under it, and its list of parts; what no record names is grouped
 * by its tags, as restic groups it.
 */
async function keepWhole(
	repo: BackupRepo,
	snapshots: ResticSnapshot[],
	policy: ResticPolicy,
	prune: boolean,
	{ db, a, signal, emit }: Keeping
): Promise<Kept> {
	// review: every snapshot of the repository, not the last ones of each path (a list cut short
	// left parts without their backup, and pending ones unseen)
	// parts let go elsewhere (by hand, by another panel) are no parts any more
	reconcileSets(repo.id, snapshots, db);
	// a run cut short first finishes what it began; weighed again, the policy could keep the rest
	// of a backup it had let go of in part. restic forgets none of a list with one that is gone:
	// only those still there are asked for
	const owed = getSetting('retention_pending', db)?.[repo.id] ?? [];
	const listed = new Set(snapshots.map((s) => s.id));
	const left = owed.filter((id) => listed.has(id));
	const pruneDue = (due: boolean) => {
		const now = { ...(getSetting('retention_prune_due', db) ?? {}) };
		if (due) now[repo.id] = true;
		else delete now[repo.id];
		setSetting('retention_prune_due', now, db);
	};
	const forgetting = async (ids: string[], pruneLast: boolean) => {
		const pending = getSetting('retention_pending', db) ?? {};
		setSetting('retention_pending', { ...pending, [repo.id]: ids }, db);
		// review: the data of what goes stays in the repository until a prune: owed until one ran,
		// whatever ends the run in between
		pruneDue(true);
		// review: on the disk before the first is let go, or a power cut could lose what was begun
		await onDisk(db);
		for (let i = 0; i < ids.length; i += 100) {
			signal.throwIfAborted();
			const chunk = ids.slice(i, i + 100);
			emit(`restic forget ${chunk.map((s) => s.slice(0, 8)).join(' ')}`);
			await a.call(
				'restic.forget-snapshots',
				{ repo: repo.spec, snapshots: chunk, prune: pruneLast && i + 100 >= ids.length },
				{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
			);
			forgetSetParts(repo.id, chunk, db);
			const now = getSetting('retention_pending', db) ?? {};
			setSetting('retention_pending', { ...now, [repo.id]: ids.slice(i + 100) }, db);
		}
		const done = { ...(getSetting('retention_pending', db) ?? {}) };
		delete done[repo.id];
		setSetting('retention_pending', done, db);
	};
	if (left.length) {
		emit(`retention: finishing ${left.length} snapshots a run cut short began to let go of`);
		await forgetting(left, false);
	}
	const gone = new Set(left);
	// under a name this server had before they are its own all the same: they used to count as
	// another server's from the day of the new name, and were never thinned again (audit 2026-12-23)
	const names = ownHostnames(db);
	const mine = snapshots
		.filter((s) => names.has(s.hostname) && !gone.has(s.id))
		.map((s) => (s.hostname === hostname() ? s : { ...s, hostname: hostname() }));
	const byId = new Map(mine.map((s) => [s.id, s]));
	// the parts of each backup as written down; then the backups' own lists in the repository (read
	// once, then written down too). A backup without a list (from before 1.45.0) is grouped by tags
	// as restic does; one whose list is lost is kept whole: its parts are not guessed
	const setOfPart = new Map<string, string>();
	const status = new Map<string, SetStatus>();
	const keep = new Set<string>();
	let lost = 0;
	for (const [part, v] of setsOfRepo(repo.id, db))
		if (byId.has(v.filesId)) {
			setOfPart.set(part, v.filesId);
			status.set(v.filesId, v.status);
		}
	for (const head of mine.filter((s) => s.tags.includes('files') && !setOfPart.has(s.id))) {
		signal.throwIfAborted();
		// a list that cannot be read right now: nothing is let go on a guess, retention waits
		const parts = await partsOfBackup(mine, head.id, {
			db,
			restic: a,
			a,
			repo,
			signal,
			complete: true
		}).catch((e: unknown) => {
			if (e instanceof PartsLost) return 'lost' as const;
			throw e;
		});
		// The panel's own history knows this one: a backup that was stopped or cut before 1.62.7
		// wrote its parts down nowhere else. It is no backup whose list was lost.
		const cut = parts === 'lost' ? cutBackupParts(repo.id, head.id, db) : null;
		if (cut) {
			recordSet(repo.id, head.id, cut, 'failed', db);
			setOfPart.set(head.id, head.id);
			for (const id of cut) if (byId.has(id) && !setOfPart.has(id)) setOfPart.set(id, head.id);
			status.set(head.id, 'failed');
			emit(`retention: backup ${head.shortId} did not end; it goes once a later one is there`);
			continue;
		}
		if (parts === 'lost') {
			lost++;
			// review: guessed by time, a part of another backup could go with it
			for (const s of [head, ...sameBackup(mine, head.id)]) keep.add(s.id);
			emit(`retention: backup ${head.shortId} kept, the list of its parts is missing`);
			continue;
		}
		setOfPart.set(head.id, head.id);
		if (parts)
			for (const s of mine)
				if (parts.has(s.id) && !setOfPart.has(s.id)) setOfPart.set(s.id, head.id);
		status.set(head.id, getSetStatus(repo.id, head.id, db));
	}
	const byShort = new Map(
		[...byId.values()].flatMap((s) => [
			...(s.original ? [[s.original.slice(0, 16), s.id] as const] : []),
			[s.id.slice(0, 16), s.id] as const
		])
	);
	const setOf: SetOf = (s) => {
		const listed = manifestOf(s);
		const filesId = listed ? byShort.get(listed.slice(0, 16)) : setOfPart.get(s.id);
		const head = filesId === undefined ? undefined : byId.get(filesId);
		if (!head || !head.tags.includes('files')) return null;
		const outcome = status.get(head.id) ?? null;
		// review: an outcome not known is not taken for a whole one
		return {
			set: head.id,
			series: seriesOf(head.tags, head.paths),
			time: head.time,
			rank: outcome === 'ok' ? 0 : outcome === null ? 1 : 2,
			failed: outcome === 'failed'
		};
	};
	// review: while a backup's list is lost, a snapshot no backup names may be one of its parts
	// (found by time only, a clock that moved could leave one out): none of them goes on a guess
	if (lost > 0) {
		const loose = mine.filter((s) => !s.tags.includes(WARM_TAG) && !setOf(s));
		for (const s of loose) keep.add(s.id);
		if (loose.length)
			emit(`retention: ${loose.length} snapshots no backup names kept while a list is lost`);
	}
	// The first pass of a backup that stops apps is of use to that backup only. One that is still
	// there is of a backup that did not end (audit 2026-12-23: only the success path took it away).
	const warm = mine.filter((s) => s.tags.includes(WARM_TAG) && !keep.has(s.id));
	const rest = mine.filter((s) => !warm.includes(s));
	const forget = [
		...warm.map((s) => s.id),
		...retentionForget(rest, hostname(), setOf, policy, keep)
	];
	const due = getSetting('retention_prune_due', db)?.[repo.id] === true;
	if (forget.length) await forgetting(forget, prune);
	// review: what an earlier run let go of is dropped from the repository too, even with nothing
	// new to let go of
	else if (prune && due) {
		emit('restic prune');
		await a.call(
			'restic.forget-snapshots',
			{ repo: repo.spec, snapshots: [], prune: true },
			{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
		);
	}
	if (prune && (forget.length > 0 || due)) pruneDue(false);
	return {
		kept: mine.length - forget.length,
		removed: left.length + forget.length,
		pruned: prune && (forget.length > 0 || due)
	};
}

/**
 * The other parts of a backup the run history has as one that failed, by its file snapshot; null
 * when the history does not know it, or knows it as one that ended.
 */
export function cutBackupParts(repoId: string, filesId: string, db: Db = getDb()): string[] | null {
	const files = db
		.select({ parentId: backupRun.parentId })
		.from(backupRun)
		.where(
			and(
				eq(backupRun.repoId, repoId),
				eq(backupRun.kind, 'files'),
				eq(backupRun.snapshotId, filesId)
			)
		)
		.get();
	if (!files?.parentId) return null;
	const parent = db
		.select({ status: backupRun.status })
		.from(backupRun)
		.where(eq(backupRun.id, files.parentId))
		.get();
	if (parent?.status !== 'failed') return null;
	return db
		.select({ snapshotId: backupRun.snapshotId })
		.from(backupRun)
		.where(eq(backupRun.parentId, files.parentId))
		.all()
		.flatMap((r) => (r.snapshotId && r.snapshotId !== filesId ? [r.snapshotId] : []));
}

/** A dump file the panel named itself: one taken on the Databases page, or pulled out of a backup. */
const OWN_DUMP = /^(restic-.+|((deploy|load)-)?\d{8}T\d{6}Z(-\d+)?)\.[a-z0-9]+$/;

/**
 * Panel start, when no backup runs: what a panel that ended during a backup left on the disk with
 * nothing that lists it. The whole copies of SQLite files a backup reads (they went only when the
 * next backup began, never with the schedule off), and dump files of the panel's own naming that
 * have no record. Returns the paths that were removed.
 */
export async function sweepBackupLeftovers(deps: Deps = {}): Promise<string[]> {
	const { db, a } = depsOf(deps);
	if (fake()) return [];
	const gone: string[] = [];
	const remove = (path: string, recursive: boolean) =>
		a.call('fs.delete', { paths: [path], recursive }, { timeoutMs: UNLIMITED_MS }).then(
			() => void gone.push(path),
			(e: unknown) => {
				if (!(e instanceof AgentError && e.code === 'not_found'))
					log.warn({ err: e, path }, 'backup: a leftover of a cut backup is not removed');
			}
		);
	const copies = await a
		.call('fs.list', { path: SQLITE_COPIES(), hidden: true, limit: 1 })
		.catch(() => null);
	if (copies) await remove(SQLITE_COPIES(), true);
	const recorded = new Set(
		db
			.select({ path: dbDump.path })
			.from(dbDump)
			.all()
			.map((d) => d.path)
	);
	for (const row of listDatabases(db)) {
		const dir = `${DUMPS_DIR()}/${row.id}`;
		const list = await a.call('fs.list', { path: dir, hidden: true }).catch(() => null);
		for (const f of list?.entries ?? [])
			if (f.type === 'file' && OWN_DUMP.test(f.name) && !recorded.has(`${dir}/${f.name}`))
				await remove(`${dir}/${f.name}`, false);
	}
	return gone;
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
			// ends meanwhile leaves a record the list shows and deletes with its file (audit
			// 2026-12-23: the path was in the memory of the job only).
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
			return { dumpId: dump.id, path: outFile, bytes: r.bytes };
		},
		{ exclusive: true, cancellable: true }
	);
}
