// Which snapshots go by the retention, whole backups at a time, and what cut ones left.
import { hostname } from 'node:os';
import type { AgentLike } from '#lib/server/agent/client.js';
import { PartsLost, partsOfBackup, sameBackup } from '#lib/server/backup/backup-parts.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import {
	manifestOf,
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
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { backupRun, dbDump } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { ownHostnames } from '#lib/server/panel/own-hostnames.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { and, eq } from 'drizzle-orm';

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
	// review: the data of what goes stays in the repository until a prune: owed until one ran,
	// whatever ends the run in between
	pruneDue(repo.id, true, db);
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
}

/**
 * Which backup each snapshot belongs to, and how that one ended. `keep`: what stays whatever the
 * policy says, because the list it is on was lost.
 */
async function wholeBackups(
	repo: BackupRepo,
	mine: ResticSnapshot[],
	{ db, a, signal, emit }: Keeping
): Promise<{ setOf: SetOf; keep: Set<string> }> {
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
	return { setOf, keep };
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
	if (left.length) {
		emit(`retention: finishing ${left.length} snapshots a run cut short began to let go of`);
		await letGoOf(repo, left, false, o);
	}
	const gone = new Set(left);
	// under a name this server had before they are its own all the same: they used to count as
	// another server's from the day of the new name, and were never thinned again (audit 2026-12-23)
	const names = ownHostnames(db);
	const mine = snapshots
		.filter((s) => names.has(s.hostname) && !gone.has(s.id))
		.map((s) => (s.hostname === hostname() ? s : { ...s, hostname: hostname() }));
	const { setOf, keep } = await wholeBackups(repo, mine, o);
	// The first pass of a backup that stops apps is of use to that backup only. One that is still
	// there is of a backup that did not end (audit 2026-12-23: only the success path took it away).
	const warm = mine.filter((s) => s.tags.includes(WARM_TAG) && !keep.has(s.id));
	const rest = mine.filter((s) => !warm.includes(s));
	const forget = [
		...warm.map((s) => s.id),
		...retentionForget(rest, hostname(), setOf, policy, keep)
	];
	const due = getSetting('retention_prune_due', db)?.[repo.id] === true;
	if (forget.length) await letGoOf(repo, forget, prune, o);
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
