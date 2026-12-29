// Which snapshots go by the retention, whole backups at a time, and what cut ones left.
import { hostname } from 'node:os';
import type { AgentLike } from '#lib/server/agent/client.js';
import { isUnmarked, PARTIAL_TAG } from '#lib/backups.js';
import { ownedBy } from '#lib/server/backup/backup-owner.js';
import { PartsLost, partsOfBackup, sameBackup } from '#lib/server/backup/backup-parts.js';
import { type BackupRepo, keepsItself } from '#lib/server/backup/backup-repos.js';
import {
	manifestOf,
	isAhead,
	oldBackupsDue,
	partsFirst,
	retentionForget,
	seriesOf,
	type SetOf
} from '#lib/server/backup/backup-retention.js';
import { type Deps, depsOf, progressLines, WARM_TAG } from '#lib/server/backup/backup-runs.js';
import { SQLITE_COPIES } from '#lib/server/backup/backup-selection.js';
import {
	forgetSetParts,
	getSetStatus,
	reconcileSets,
	recordSet,
	setsOfRepo,
	type SetStatus
} from '#lib/server/backup/backup-sets.js';
import { allSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { releaseList } from '#lib/server/backup/snapshot-list.js';
import { adoptDump, DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { backupRun, dbDump } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { and, eq } from 'drizzle-orm';

type Keeping = { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void };
type Kept = { kept: number; removed: number; pruned: boolean };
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

/** Whether the data of what was let go of still waits in the repository for a prune. */
function pruneDue(repoId: string, due: boolean, db: Db): void {
	const now = { ...(getSetting('retention_prune_due', db) ?? {}) };
	if (due) now[repoId] = true;
	else delete now[repoId];
	setSetting('retention_prune_due', now, db);
}

/** Lets go of the snapshots, a hundred at a time; what is begun is written down until it is done. */
async function letGoOf(
	repo: BackupRepo,
	ids: string[],
	pruneLast: boolean,
	{ db, a, signal, emit }: Keeping
): Promise<void> {
	const pending = getSetting('retention_pending', db) ?? {};
	setSetting('retention_pending', { ...pending, [repo.id]: ids }, db);
	// the data of what goes stays in the repository until a prune: owed until one ran,
	// whatever ends the run in between
	pruneDue(repo.id, true, db);
	// on the disk before the first is let go, or a power cut could lose what was begun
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
}

/**
 * Which backup each snapshot belongs to, and how that one ended. `keep`: what stays whatever the
 * policy says, because the list it is on was lost. `old`: the backups that never had a list, and what
 * may be a part of one.
 */
async function wholeBackups(
	repo: BackupRepo,
	mine: ResticSnapshot[],
	{ db, a, signal, emit }: Keeping
): Promise<{ setOf: SetOf; keep: Set<string>; old: ResticSnapshot[] }> {
	const byId = new Map(mine.map((s) => [s.id, s]));
	// the parts of each backup as written down; then the backups' own lists in the repository (read
	// once, then written down too). A backup without a list (from before 1.45.0) is grouped by tags
	// as restic does; one whose list is lost is kept whole: its parts are not guessed
	const setOfPart = new Map<string, string>();
	const status = new Map<string, SetStatus>();
	const keep = new Set<string>();
	const oldHeads = new Set<string>();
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
			// before: guessed by time, a part of another backup could go with it
			for (const s of [head, ...sameBackup(mine, head.id)]) keep.add(s.id);
			emit(`retention: backup ${head.shortId} kept, the list of its parts is missing`);
			continue;
		}
		if (!parts) {
			oldHeads.add(head.id);
			continue;
		}
		setOfPart.set(head.id, head.id);
		for (const s of mine) if (parts.has(s.id) && !setOfPart.has(s.id)) setOfPart.set(s.id, head.id);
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
		// an outcome not known is not taken for a whole one
		return {
			set: head.id,
			series: seriesOf(head.tags, head.paths),
			time: head.time,
			rank: outcome === 'ok' ? 0 : outcome === null ? 1 : 2,
			failed: outcome === 'failed'
		};
	};
	// while a backup's list is lost, a snapshot no backup names may be one of its parts
	// (found by time only, a clock that moved could leave one out): none of them goes on a guess
	if (lost > 0) {
		const loose = mine.filter((s) => !s.tags.includes(WARM_TAG) && !setOf(s));
		for (const s of loose) keep.add(s.id);
		if (loose.length)
			emit(`retention: ${loose.length} snapshots no backup names kept while a list is lost`);
	}
	const old = oldHeads.size
		? mine.filter(
				(s) =>
					oldHeads.has(s.id) ||
					(isUnmarked(s.tags) && !s.tags.includes(WARM_TAG) && !keep.has(s.id) && !setOf(s))
			)
		: [];
	return { setOf, keep, old };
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
	o: Keeping
): Promise<Kept> {
	const { db, a, signal, emit } = o;
	// every snapshot of the repository, not the last ones of each path (a list cut short
	// left parts without their backup, and pending ones unseen)
	// parts let go elsewhere (by hand, by another panel) are no parts any more
	reconcileSets(repo.id, snapshots, db);
	if (keepsItself(repo)) {
		emit('retention: the backup server lets old backups go itself; nothing is deleted from here');
		return { kept: snapshots.length, removed: 0, pruned: false };
	}
	// a run cut short first finishes what it began; weighed again, the policy could keep the rest
	// of a backup it had let go of in part. restic forgets none of a list with one that is gone:
	// only those still there are asked for
	const owed = getSetting('retention_pending', db)?.[repo.id] ?? [];
	const listed = new Set(snapshots.map((s) => s.id));
	const left = owed.filter((id) => listed.has(id));
	if (left.length) {
		emit(`retention: finishing ${left.length} snapshots a run cut short began to let go of`);
		await letGoOf(repo, left, false, o);
	}
	const gone = new Set(left);
	// under a name this server had before they are its own all the same: they used to count as
	// another server's from the day of the new name, and were never thinned again
	const own = ownedBy(db);
	const mine = snapshots
		.filter((s) => own(s) && !gone.has(s.id))
		.map((s) => (s.hostname === hostname() ? s : { ...s, hostname: hostname() }));
	const { setOf, keep, old } = await wholeBackups(repo, mine, o);
	const whole = mine.flatMap((s) => {
		const of = s.tags.includes('files') && !s.tags.includes(PARTIAL_TAG) ? setOf(s) : null;
		return of?.rank === 0 ? [of.time] : [];
	});
	const oldGo = old.length > 0 && oldBackupsDue(old, whole, policy);
	if (old.length)
		emit(
			`retention: ${old.length} snapshots of backups without a list of their parts ${oldGo ? 'go together, all of them are past their time' : 'are kept together until all of them are past their time'}`
		);
	for (const s of old) keep.add(s.id);
	// The first pass of a backup that stops apps is of use to that backup only. One that is still
	// there is of a backup that did not end (before: only the success path took it away).
	const warm = mine.filter((s) => s.tags.includes(WARM_TAG) && !keep.has(s.id));
	const rest = mine.filter((s) => !warm.includes(s));
	const ahead = rest.filter((s) => isAhead(s.time)).length;
	if (ahead)
		emit(
			`retention: ${ahead} snapshots are dated in the future (the clock of this server was ahead); they are kept and not counted`
		);
	const forget = [
		...warm.map((s) => s.id),
		...(oldGo ? partsFirst(old) : []),
		...retentionForget(rest, hostname(), setOf, policy, keep)
	];
	const due = getSetting('retention_prune_due', db)?.[repo.id] === true;
	if (forget.length) await letGoOf(repo, forget, prune, o);
	// what an earlier run let go of is dropped from the repository too, even with nothing
	// new to let go of
	else if (prune && due) {
		emit('restic prune');
		await a.call(
			'restic.forget-snapshots',
			{ repo: repo.spec, snapshots: [], prune: true },
			{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
		);
	}
	if (prune && (forget.length > 0 || due)) pruneDue(repo.id, false, db);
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

/** A dump file the panel named itself: one taken on the Databases page, uploaded there, or pulled out of a backup. */
const OWN_DUMP =
	/^(restic-.+|((deploy|load)-)?\d{8}T\d{6}Z(-\d+)?|\d{8}T\d{6}Z-upload-.+)\.[a-z0-9]+$/;
/** One the agent was still writing (agent/src/part-file.ts). */
const HALF_DUMP = /^(restic-.+|restore-.+|((deploy|load)-)?\d{8}T\d{6}Z(-\d+)?)\.[a-z0-9]+\.part$/;

/**
 * Panel start, when no backup runs: what a panel that ended during a backup left on the disk with
 * nothing that lists it. The whole copies of SQLite files a backup reads (they went only when the
 * next backup began, never with the schedule off), and dumps that were still being written. A whole
 * dump no record knows gets one: the panel's database came back out of an older copy, and every dump
 * taken since that copy was deleted at the next start.
 */
export async function sweepBackupLeftovers(
	deps: Deps = {}
): Promise<{ removed: string[]; adopted: string[] }> {
	const { db, a } = depsOf(deps);
	const removed: string[] = [];
	const adopted: string[] = [];
	const remove = (path: string, recursive: boolean) =>
		a.call('fs.delete', { paths: [path], recursive }, { timeoutMs: UNLIMITED_MS }).then(
			() => void removed.push(path),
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
		const files = (list?.entries ?? []).filter((f) => f.type === 'file');
		for (const f of files) if (HALF_DUMP.test(f.name)) await remove(`${dir}/${f.name}`, false);
		const unknown = files.filter(
			(f) => !f.name.endsWith('.part') && OWN_DUMP.test(f.name) && !recorded.has(`${dir}/${f.name}`)
		);
		// the oldest first: the list shows them in the order of their records
		for (const f of unknown.sort((x, y) => x.mtime.localeCompare(y.mtime))) {
			adoptDump(row, `${dir}/${f.name}`, f, db);
			adopted.push(`${dir}/${f.name}`);
		}
	}
	return { removed, adopted };
}
