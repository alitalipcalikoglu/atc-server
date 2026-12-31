// The record of backup, check and restore runs, the line each repository keeps, and what a finished
// run says about itself.
import { type BackupGap, PARTIAL_TAG, type RunError } from '#lib/backups.js';
import { formatBytes } from '#lib/format.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { DockerSource } from '#lib/server/backup/backup-docker.js';
import type { BackupPolicy, BackupScope } from '#lib/server/backup/backup-purpose.js';
import { type BackupRepo, describeRepo, listRepos } from '#lib/server/backup/backup-repos.js';
import { agentOf, backupHooks, PANEL_COPY } from '#lib/server/backup/backup-selection.js';
import { filesOfSetParts, partsOfSet } from '#lib/server/backup/backup-sets.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { copyAside } from '#lib/server/db/care.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { backupRun } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, count, desc, eq, isNull, ne, not, notInArray, or, type SQL } from 'drizzle-orm';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

// ---- runs --------------------------------------------------------------------------------------
/**
 * Deletes every run record except the newest `keep` (the maintenance setting unless given), what
 * still runs, and the finished restores: such a record is all that knows the folder of an opened
 * backup. Audit 2026-12-23: with a backup every night the window was full within weeks, the record
 * went, and the folder of tens of gigabytes stayed where nothing listed or removed it.
 */
export function pruneRuns(db: Db = getDb(), keep = getMaintenance(db).backupRuns): number {
	return db.delete(backupRun).where(beyond(db, keep)).run().changes;
}
/** How many run records are past the newest `keep` and would go. */
export const countPrunableRuns = (db: Db, keep: number): number => rowsWhere(db, beyond(db, keep));

const rowsWhere = (db: Db, where: SQL | undefined): number =>
	db.select({ n: count() }).from(backupRun).where(where).get()?.n ?? 0;
// what still runs stays, and every finished restore: its record knows the folder on the disk
const removable = and(
	ne(backupRun.status, 'running'),
	not(and(eq(backupRun.kind, 'restore'), eq(backupRun.status, 'ok'))!)
);
const beyond = (db: Db, keep: number) =>
	and(
		removable,
		notInArray(
			backupRun.id,
			db
				.select({ id: backupRun.id })
				.from(backupRun)
				.orderBy(desc(backupRun.startedAt), desc(backupRun.id))
				.limit(keep)
		)
	);

/** How many run records "clear history" would remove right now. */
export const countClearableRuns = (db: Db = getDb()): number => rowsWhere(db, removable);

/**
 * Empties the run history except what is still needed: running jobs and successful restores (their
 * directories are listed on the snapshots tab and removed from there).
 */
export const clearRuns = (db: Db = getDb()): number =>
	db.delete(backupRun).where(removable).run().changes;
/** Finished restores whose directory is still on disk, newest first: independent of the run window. */
export function listRestores(db: Db = getDb()): BackupRunRow[] {
	return db
		.select()
		.from(backupRun)
		.where(and(eq(backupRun.kind, 'restore'), eq(backupRun.status, 'ok')))
		.orderBy(desc(backupRun.startedAt), desc(backupRun.id))
		.all();
}
export function listRuns(limit = 50, db: Db = getDb()): BackupRunRow[] {
	return db
		.select()
		.from(backupRun)
		.orderBy(desc(backupRun.startedAt), desc(backupRun.id))
		.limit(limit)
		.all();
}
export function getRun(id: number, db: Db = getDb()): BackupRunRow | undefined {
	return db.select().from(backupRun).where(eq(backupRun.id, id)).get();
}
/**
 * The newest run of a kind, of one repository when `repoId` is given. One the user stopped is left
 * out: it says nothing about the state of the backups.
 */
export function lastRun(kind: string, db: Db = getDb(), repoId?: string): BackupRunRow | undefined {
	return db
		.select()
		.from(backupRun)
		.where(
			and(
				eq(backupRun.kind, kind),
				or(isNull(backupRun.error), ne(backupRun.error, STOPPED)),
				repoId === undefined ? undefined : eq(backupRun.repoId, repoId)
			)
		)
		.orderBy(desc(backupRun.startedAt), desc(backupRun.id))
		.limit(1)
		.get();
}
/**
 * The newest whole backup of the plan (one-stack backups before a store update aside), of one
 * repository when given. History from before whole backups were written down: its file run.
 */
export function lastBackup(db: Db = getDb(), repoId?: string): BackupRunRow | undefined {
	return lastRun('backup', db, repoId) ?? lastRun('files', db, repoId);
}
/** Runs that were cut off by a restart of the panel: their end will never be written otherwise. */
export function closeInterruptedRuns(db: Db = getDb(), now = new Date()): number {
	return db
		.update(backupRun)
		.set({ status: 'failed', error: INTERRUPTED, finishedAt: now.toISOString() })
		.where(eq(backupRun.status, 'running'))
		.run().changes;
}
export function openRun(
	db: Db,
	repoId: string,
	kind: string,
	trigger: BackupRunRow['trigger'],
	now: Date,
	parentId: number | null = null
): BackupRunRow {
	return db
		.insert(backupRun)
		.values({ repoId, kind, trigger, status: 'running', startedAt: now.toISOString(), parentId })
		.returning()
		.get();
}
export function closeRun(
	db: Db,
	run: BackupRunRow,
	patch: Partial<Pick<BackupRunRow, 'status' | 'snapshotId' | 'bytes' | 'files' | 'log' | 'error'>>,
	now: Date
): BackupRunRow {
	const row = db
		.update(backupRun)
		.set({ ...patch, finishedAt: now.toISOString() })
		.where(eq(backupRun.id, run.id))
		.returning()
		.get();
	for (const fn of backupHooks.finished) {
		try {
			fn(row);
		} catch (e) {
			log.error({ err: e }, 'backup hook failed');
		}
	}
	return row;
}
/** Errors the panel writes itself; the labels are in backup-labels.ts. */
const INTERRUPTED: RunError = 'interrupted';
export const STOPPED: RunError = 'stopped';
export const message = (e: unknown) => errMessage(e);

/**
 * The consistent SQLite copy restic reads instead of the live file, made on a thread of its own:
 * copying a large database would stop the panel until it is done.
 */
export async function snapshotPanelDb(db: Db = getDb(), target = PANEL_COPY()): Promise<string> {
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	rmSync(target, { force: true });
	await copyAside(db, target);
	chmodSync(target, 0o600);
	return target;
}

export type Deps = {
	db?: Db;
	agent?: AgentLike;
	now?: () => Date;
	docker?: (db: Db, only?: string, unread?: (why: string) => void) => Promise<DockerSource[]>;
	/** What this server has that the plan does not save. */
	gaps?: (
		db: Db,
		docker: readonly DockerSource[],
		folders?: readonly string[]
	) => Promise<BackupGap[]>;
	/** Writes the consistent copy of the panel database; returns where. */
	copyPanel?: (db: Db) => Promise<string>;
	/** How long a deletion waits for whoever reads the opened backup. */
	archiveWaitMs?: number;
};
export const depsOf = (deps: Deps) => ({
	db: deps.db ?? getDb(),
	a: agentOf(deps),
	now: deps.now ?? (() => new Date())
});

/** One operation per repository at a time; the next one waits instead of failing on restic's lock. */
const queues = new Map<string, Promise<unknown>>();
/** An operation runs or waits on the repository (a backup, a restore, a check…). */
export const repoBusy = (id: string): boolean => queues.has(id);
const turns = new Map<string, number>();
/** How many operations were given to the repository; the same number twice: none came in between. */
export const repoTurns = (id: string): number => turns.get(id) ?? 0;
export async function inTurn<T>(
	repo: BackupRepo,
	emit: (line: string) => void,
	signal: AbortSignal,
	work: () => Promise<T>
): Promise<T> {
	turns.set(repo.id, repoTurns(repo.id) + 1);
	const before = queues.get(repo.id);
	const run = (async () => {
		if (before) {
			emit(`${repo.name}: waiting for the operation that is running on it`);
			await Promise.race([
				before,
				new Promise((done) => signal.addEventListener('abort', done, { once: true }))
			]);
		}
		signal.throwIfAborted();
		return work();
	})();
	const tail = Promise.allSettled([before, run]);
	queues.set(repo.id, tail);
	void tail.then(() => {
		if (queues.get(repo.id) === tail) queues.delete(repo.id);
	});
	return run;
}

/** Runs `work` with a run record that is closed whatever happens. */
export async function recorded<T>(
	{
		db,
		now,
		signal,
		parentId = null
	}: {
		db: Db;
		now: () => Date;
		signal: AbortSignal;
		/** The whole backup this part belongs to: a restore takes the parts of one backup together. */
		parentId?: number | null;
	},
	repoId: string,
	kind: string,
	trigger: BackupRunRow['trigger'],
	work: () => Promise<{ result: T; record: Parameters<typeof closeRun>[2] }>
): Promise<{ result: T; status: BackupRunRow['status'] }> {
	const run = openRun(db, repoId, kind, trigger, now(), parentId);
	try {
		const { result, record } = await work();
		return { result, status: closeRun(db, run, { status: 'ok', ...record }, now()).status };
	} catch (e) {
		closeRun(db, run, { status: 'failed', error: signal.aborted ? STOPPED : message(e) }, now());
		throw e;
	}
}

/**
 * The snapshots saved by the same whole backup as this file snapshot, as the panel wrote them down;
 * null when it has none (a backup from before 1.39.0, another server's, a new panel): then the
 * backup's own list in the repository is read, or the snapshots are matched by their time.
 */
export function partsOf(repoId: string, filesId: string, db: Db = getDb()): Set<string> | null {
	return partsOfSet(repoId, filesId, db);
}

/** For each snapshot the panel saved as part of a whole backup: that backup's file snapshot. */
export function filesOfParts(
	repoId: string,
	ids: readonly string[],
	db: Db = getDb()
): Map<string, string> {
	return filesOfSetParts(repoId, ids, db);
}

/** Progress of restic as job lines: every tenth percent once, and what restic itself says. */
export function progressLines(
	emit: (line: string) => void
): (event: string, data: unknown) => void {
	let last = -1;
	return (_event, data) => {
		const p = data as { percent?: number; bytesDone?: number; totalBytes?: number; line?: string };
		if (typeof p.line === 'string') emit(p.line);
		else if (typeof p.percent === 'number') {
			const step = Math.floor(p.percent / 5) * 5;
			if (step === last) return;
			last = step;
			emit(`  ${step}% (${formatBytes(p.bytesDone ?? 0)} / ${formatBytes(p.totalBytes ?? 0)})`);
		}
	};
}

export type Run = {
	db: Db;
	a: AgentLike;
	/** The agent of this server, where the E2E runs have a stand-in for restic only. */
	host: AgentLike | undefined;
	now: () => Date;
	emit: (line: string) => void;
	signal: AbortSignal;
	trigger: BackupRunRow['trigger'];
	docker: DockerSource[];
	policy: BackupPolicy;
	/** Only this, whatever the plan includes; else everything the plan says. */
	only?: BackupScope;
	/** What belongs to saved things and is in no backup, one line each (backup-gaps.ts). */
	missed: string[];
	/** What could not be read for this backup; it is told in every repository. */
	unread: {
		/** Why the Docker part could not be read: it counts as a failed part. */
		docker?: string;
		/** Why the kinds of data in the volumes could not be read. */
		kinds?: string;
		/** What belongs to saved things and is in no backup could not be found out. */
		gaps?: boolean;
		/** The settings of the server, one line each. */
		settings: string[];
	};
};
/**
 * Snapshots of a one-stack backup carry it, so retention keeps them in a group of their own: a
 * newer partial snapshot never takes the place of the night's full one.
 */
export { PARTIAL_TAG };
/** The copy taken before the chosen apps are stopped, so that little is left to read after it. */
export const WARM_TAG = 'warm';
/** Tag of a copy of a database's live files: its dump failed, or the panel has none for it. */
export const INCONSISTENT_TAG = 'inconsistent';
export const chosen = (db: Db, ids: readonly string[] | undefined): BackupRepo[] => {
	const repos = listRepos(db).filter((r) => (ids ? ids.includes(r.id) : r.scheduled));
	if (repos.length === 0) throw new Error('no backup repository configured');
	return repos;
};

/** One part of a backup as it went: when it was taken and whether it is usable. */
export type BackupPart = {
	label: string;
	status: 'ok' | 'warning' | 'failed';
	startedAt: string;
	finishedAt: string;
	/** A copy of a database's live files, without a dump: it may not be consistent. */
	inconsistent?: boolean;
};
/** success: every part saved; partial: some failed; failed: nothing usable was saved. */
export type BackupOutcome = 'ok' | 'warning' | 'partial' | 'failed';
/**
 * ok: every part saved cleanly; warning: every part saved, some with files that could not be read
 * or a database copied while it ran; partial: some failed; failed: nothing usable was saved.
 */
export function backupOutcome(parts: readonly BackupPart[]): BackupOutcome {
	const failed = parts.filter((p) => p.status === 'failed').length;
	if (failed === 0) return parts.some((p) => p.status === 'warning') ? 'warning' : 'ok';
	return failed === parts.length ? 'failed' : 'partial';
}
/**
 * The run kind of a backup as a whole: `backup`, `backup:stack:<name>` for one stack, or
 * `backup:before:<kind>:<id>` for what a restore replaces.
 */
export const backupKind = (scope?: string): string =>
	scope ? `backup:${scope.includes(':') ? 'before' : 'stack'}:${scope}` : 'backup';
/** First start and last end of the parts: the backup is not one moment but this window. */
export function partsWindow(
	parts: readonly Pick<BackupPart, 'startedAt' | 'finishedAt'>[]
): { from: string; to: string } | null {
	if (parts.length === 0) return null;
	const from = parts.map((p) => p.startedAt).sort()[0];
	const to = parts
		.map((p) => p.finishedAt)
		.sort()
		.at(-1)!;
	return { from, to };
}
/** The summary record's log: one line per part, with its time, then the window. */
export function partsLog(
	parts: readonly BackupPart[],
	retention: string,
	downtime: string | null = null
): string {
	const w = partsWindow(parts);
	return [
		...parts.map(
			(p) =>
				`${p.status.padEnd(7)} ${p.startedAt} → ${p.finishedAt}  ${p.label}${p.inconsistent ? ' (copy of live database files, may be inconsistent)' : ''}`
		),
		...(w ? [`parts taken between ${w.from} and ${w.to}`] : []),
		...(downtime ? [downtime] : []),
		retention
	].join('\n');
}

/** Runs `work` for every repository in turn; one that fails does not stop the others. */
export async function eachRepo(
	repos: readonly BackupRepo[],
	run: Pick<Run, 'emit' | 'signal'>,
	what: string,
	work: (repo: BackupRepo) => Promise<string[]>
): Promise<void> {
	const failed: string[] = [];
	for (const repo of repos) {
		run.emit(`== ${repo.name} (${describeRepo(repo.spec).target})`);
		try {
			const parts = await inTurn(repo, run.emit, run.signal, () => work(repo));
			if (parts.length) failed.push(`${repo.name} (${parts.join(', ')})`);
		} catch (e) {
			if (run.signal.aborted) throw new Error(STOPPED, { cause: e });
			run.emit(`${repo.name} failed: ${message(e)}`);
			failed.push(`${repo.name} (${message(e)})`);
		}
	}
	if (failed.length) throw new Error(`${what} failed: ${failed.join('; ')}`);
}

export type Targets = {
	/** Which repositories; without it the scheduled ones. */
	repoIds?: readonly string[];
};
