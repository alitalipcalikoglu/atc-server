// The folders a restore writes its files to: made, measured and cleared.
import { agentOf } from '#lib/server/agent/agent-of.js';
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';
import { closeArchive, forgetView } from '#lib/server/backup/archive-use.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import {
	type Deps,
	depsOf,
	listRestores,
	message,
	progressLines,
	recorded
} from '#lib/server/backup/backup-runs.js';
import { inTurn } from '#lib/server/backup/repo-turn.js';
import { RESTORE_DIR } from '#lib/server/backup/backup-selection.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { backupRun } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { notThere, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { eq } from 'drizzle-orm';

const shortId = (snapshot: string): string => snapshot.slice(0, 8);
/** A name of its own for every copy taken out of a snapshot: two never share a file. */
export const copyName = (snapshot: string, at: Date): string =>
	`${shortId(snapshot)}-${at.toISOString().replace(/[:.]/g, '-')}`;

/** File snapshots that are restored already: snapshot id → its restores, newest first. */
export function restoredSnapshots(db: Db = getDb()): Map<string, BackupRunRow[]> {
	return Map.groupBy(
		listRestores(db).filter((r) => r.snapshotId !== null),
		(r) => r.snapshotId!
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
			const { result, runId } = await inTurn(repo, emit, signal, () =>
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
			return { ...result, target, runId };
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
		// only a folder already gone counts as removed; one the disk or the agent kept stays
		// listed, or its space would look freed while it is still taken
		await agentOf(deps)
			.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 600_000 })
			.catch((e: unknown) => {
				if (!notThere(e)) throw e;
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
	if (runningJob('backup.restore')) return out;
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
