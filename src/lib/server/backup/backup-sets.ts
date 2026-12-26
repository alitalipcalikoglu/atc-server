// The snapshots each whole backup is made of, kept apart from the run history: clearing the history
// or its nightly trim leaves them, so retention and restores keep putting the same parts together.
import { and, eq, inArray } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { backupRun, backupSet } from '#lib/server/db/schema.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

/** A backup's outcome; null when only its list of parts is known (another server's backup). */
export type SetStatus = 'ok' | 'warning' | 'partial' | 'failed' | null;

/** Writes down the parts of the backup of `filesId` (the file snapshot is a part of its own). */
export function recordSet(
	repoId: string,
	filesId: string,
	parts: readonly string[],
	status: SetStatus = null,
	db: Db = getDb()
): void {
	const ids = [...new Set([filesId, ...parts])];
	db.transaction((tx) => {
		for (let i = 0; i < ids.length; i += 200)
			tx.insert(backupSet)
				.values(ids.slice(i, i + 200).map((partId) => ({ repoId, filesId, partId, status })))
				.onConflictDoNothing()
				.run();
	});
}

/** The outcome of the backup of `filesId`, once it is known. */
export function setStatus(
	repoId: string,
	filesId: string,
	status: SetStatus,
	db: DbOrTx = getDb()
) {
	db.update(backupSet)
		.set({ status, unchecked: false })
		.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
		.run();
}

/**
 * The other parts of the backup of `filesId` in the repository `repoId`; null when none are
 * written down. Review: by repository, or a copy of a repository added as another one would
 * answer for this one.
 */
export function partsOfSet(repoId: string, filesId: string, db: Db = getDb()): Set<string> | null {
	if (!filesId) return null;
	const rows = db
		.select({ partId: backupSet.partId })
		.from(backupSet)
		.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
		.all();
	if (rows.length === 0) return null;
	return new Set(rows.flatMap((r) => (r.partId !== filesId ? [r.partId] : [])));
}

/** For each of `ids` written down as a part of a backup in `repoId`: its file snapshot. */
export function filesOfSetParts(
	repoId: string,
	ids: readonly string[],
	db: DbOrTx = getDb()
): Map<string, string> {
	const out = new Map<string, string>();
	for (let i = 0; i < ids.length; i += 500)
		for (const r of db
			.select({ partId: backupSet.partId, filesId: backupSet.filesId })
			.from(backupSet)
			.where(and(eq(backupSet.repoId, repoId), inArray(backupSet.partId, ids.slice(i, i + 500))))
			.all())
			if (r.partId !== r.filesId) out.set(r.partId, r.filesId);
	return out;
}

/** Every part written down for a repository, with its backup. */
export function setsOfRepo(
	repoId: string,
	db: Db = getDb()
): Map<string, { filesId: string; status: SetStatus }> {
	return new Map(
		db
			.select()
			.from(backupSet)
			.where(eq(backupSet.repoId, repoId))
			.all()
			.map((r) => [
				r.partId,
				{ filesId: r.filesId, status: r.unchecked ? null : (r.status as SetStatus) }
			])
	);
}

/** Snapshots the repository let go of are no part of anything any more. */
export function forgetSetParts(repoId: string, ids: readonly string[], db: DbOrTx = getDb()): void {
	for (let i = 0; i < ids.length; i += 500)
		db.delete(backupSet)
			.where(and(eq(backupSet.repoId, repoId), inArray(backupSet.partId, ids.slice(i, i + 500))))
			.run();
}

export const hasUnchecked = (repoId: string, db: Db = getDb()): boolean =>
	db
		.select({ id: backupSet.partId })
		.from(backupSet)
		.where(and(eq(backupSet.repoId, repoId), eq(backupSet.unchecked, true)))
		.limit(1)
		.get() !== undefined;

/** The backups `ids` are parts of: their outcome is not known until the repository is read again. */
export function markUnchecked(repoId: string, ids: readonly string[], db: Db = getDb()): void {
	db.transaction((tx) => {
		const own = tx;
		for (const filesId of new Set(filesOfSetParts(repoId, ids, own).values()))
			own
				.update(backupSet)
				.set({ unchecked: true })
				.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
				.run();
	});
}

/**
 * After the repository let go of `ids` by hand: they are parts of nothing, and each backup that lost
 * one is partial, in one write. `gone`: everything this deletion let go of so far, whose own
 * backups are no backups any more.
 */
export function letGoOfParts(
	repoId: string,
	ids: readonly string[],
	gone: ReadonlySet<string>,
	db: Db = getDb()
): void {
	db.transaction((tx) => {
		const own = tx;
		const touched = new Set(filesOfSetParts(repoId, ids, own).values());
		forgetSetParts(repoId, ids, own);
		for (const filesId of touched)
			if (!gone.has(filesId)) setStatus(repoId, filesId, 'partial', own);
	});
}

/**
 * A repair writes a damaged snapshot again under a new id, without what could not be read. The parts
 * written down follow it, or the backup fell to pieces: its list of parts counted as lost and
 * nothing of it could be restored (audit 2026-12-26). It lost data: it is no whole backup any more.
 */
function followRewritten(
	repoId: string,
	snapshots: readonly Pick<ResticSnapshot, 'id' | 'original'>[],
	db: Db
): void {
	const here = new Set(snapshots.map((s) => s.id));
	const now = new Map(
		snapshots.flatMap((s) => (s.original && !here.has(s.original) ? [[s.original, s.id]] : []))
	);
	if (now.size === 0) return;
	const own = (id: string) => and(eq(backupSet.repoId, repoId), eq(backupSet.partId, id));
	db.transaction((tx) => {
		const rows = tx.select().from(backupSet).where(eq(backupSet.repoId, repoId)).all();
		const written = new Set(rows.map((r) => r.partId));
		const moved = rows.filter((r) => now.has(r.partId) && !written.has(now.get(r.partId)!));
		if (moved.length === 0) return;
		for (const r of moved) {
			const id = now.get(r.partId)!;
			tx.update(backupSet).set({ partId: id }).where(own(r.partId)).run();
			tx.update(backupRun)
				.set({ snapshotId: id })
				.where(and(eq(backupRun.repoId, repoId), eq(backupRun.snapshotId, r.partId)))
				.run();
		}
		for (const filesId of new Set(moved.map((r) => r.filesId)))
			tx.update(backupSet)
				.set({ filesId: now.get(filesId) ?? filesId, status: 'partial' })
				.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
				.run();
	});
}

/**
 * Makes the parts written down agree with the repository (`snapshots`: every one in it): a
 * snapshot let go elsewhere (by hand, by restic, by another panel) is no part any more, and a
 * backup that lost a part that way is no longer whole. The number of parts dropped.
 */
export function reconcileSets(
	repoId: string,
	snapshots: readonly Pick<ResticSnapshot, 'id' | 'original'>[],
	db: Db = getDb()
): number {
	followRewritten(repoId, snapshots, db);
	const present = new Set(snapshots.map((s) => s.id));
	const gone = db
		.select()
		.from(backupSet)
		.where(eq(backupSet.repoId, repoId))
		.all()
		.filter((r) => !present.has(r.partId));
	const compared = () =>
		db
			.update(backupSet)
			.set({ unchecked: false })
			.where(and(eq(backupSet.repoId, repoId), eq(backupSet.unchecked, true)))
			.run();
	if (gone.length === 0) return (compared(), 0);
	db.transaction((tx) => {
		forgetSetParts(
			repoId,
			gone.map((r) => r.partId),
			tx
		);
		for (const filesId of new Set(gone.map((r) => r.filesId)))
			if (present.has(filesId))
				tx.update(backupSet)
					.set({ status: 'partial' })
					.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
					.run();
		compared();
	});
	return gone.length;
}

/** The outcome written down for the backup of `filesId`; null when none is known. */
export function getSetStatus(repoId: string, filesId: string, db: Db = getDb()): SetStatus {
	const row = db
		.select({ status: backupSet.status, unchecked: backupSet.unchecked })
		.from(backupSet)
		.where(and(eq(backupSet.repoId, repoId), eq(backupSet.filesId, filesId)))
		.get();
	return row?.unchecked ? null : ((row?.status as SetStatus | undefined) ?? null);
}
