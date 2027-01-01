// Puts one item of an opened backup back where it belongs: checks first, the current one is set
// aside, the one from the backup takes its place with its records and links, and only when it works
// is the old one deleted. Anything that fails on the way brings the old state back.
import { agentOf } from '#lib/server/agent/agent-of.js';
import { besideNoBackup } from '#lib/server/backup/backup-gate.js';
import { releaseList } from '#lib/server/backup/snapshot-list.js';
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';
import { withArchive, type Archive } from '#lib/server/backup/archive.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { dumpDatabase } from '#lib/server/databases/dumps.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { holding } from '#lib/server/backup/restore-holding.js';
import { scopeOf, stateOf } from '#lib/server/backup/restore-scope.js';
import { getRepo } from '#lib/server/backup/backup-repos.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { recorded } from '#lib/server/backup/backup-runs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { partsOfBackup, sameBackup } from '#lib/server/backup/backup-parts.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { releaseName } from '#lib/server/apps/deploy-release.js';
import { cancelJob, follow, noteWarnings, startJob, type Job } from '#lib/server/platform/jobs.js';
import { invalidateListings } from '#lib/server/host/files-view.js';
import {
	defaultAgent,
	defaultRunners,
	wholeOnDisk,
	type RestoreContext
} from '#lib/server/backup/restore-context.js';
import { restoreDatabaseItem } from '#lib/server/backup/restore-database.js';
import { restoreDockerItem } from '#lib/server/backup/restore-docker.js';
import { restoreFolder } from '#lib/server/backup/restore-folder.js';
import { restoreApp, restoreSite } from '#lib/server/backup/restore-files.js';
import { restorePanelPart } from '#lib/server/backup/restore-panel.js';
import { Undo } from '#lib/server/backup/undo.js';
import {
	endInterruptedRestore,
	restoreJournal,
	takeBack,
	touchesMail
} from '#lib/server/backup/restore-journal.js';
import { holdMail } from '#lib/server/mail/turn.js';
import { JOB_STOPPED } from '#lib/jobs.js';
import { putServerPart, serverCopyOf } from '#lib/server/backup/server-copy.js';
import { PANEL_PARTS, SERVER_PARTS, type PanelPart, type RestoreKind } from '#lib/restore.js';
import { damagedDump, isOriginTag, itemKey } from '#lib/backups.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import type { Runners } from '#lib/server/apps/deploy-jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';

/**
 * The file snapshot a Docker snapshot is put back through: its backup holds what the stack or
 * container looked like. Null when there is none, when that backup does not hold this snapshot, or
 * when it has a newer copy of the same data, because that newer one is what a restore takes.
 * `parts`: what `partsOfBackup` says of that file snapshot, the same answer a restore works from.
 */
export function wholeBackupOf(
	all: readonly ResticSnapshot[],
	snapshot: ResticSnapshot,
	files: ResticSnapshot | null,
	parts: ReadonlySet<string> | null
): ResticSnapshot | null {
	if (!files) return null;
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	const backup = sameBackup(all, files.id, parts);
	if (!backup.some((s) => s.id === snapshot.id)) return null;
	const what = (s: ResticSnapshot) =>
		s.tags
			.filter((t) => !isOriginTag(t))
			.sort()
			.join();
	const same = (s: ResticSnapshot) => what(s) === what(snapshot);
	return backup.some((s) => same(s) && at(s) > at(snapshot)) ? null : files;
}

/**
 * The file snapshot a Docker snapshot belongs to: as the panel recorded it (`recorded`), otherwise
 * the last one of the same server before it, then checked against that backup's parts.
 */
export function filesCandidate(
	all: readonly ResticSnapshot[],
	snapshot: ResticSnapshot,
	recorded: string | null
): ResticSnapshot | null {
	if (recorded) return all.find((s) => s.id === recorded) ?? null;
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	return all
		.filter(
			(s) => s.hostname === snapshot.hostname && s.tags.includes('files') && at(s) <= at(snapshot)
		)
		.reduce<ResticSnapshot | null>((best, s) => (best && at(best) >= at(s) ? best : s), null);
}

/**
 * The parts a restore may use. A dump that was written again by a repair lacks rows in the middle
 * and can still load without an error: it counts as no dump, and what needs it is refused.
 */
export const usableParts = (parts: readonly ResticSnapshot[]): ResticSnapshot[] =>
	parts.filter((s) => !damagedDump(s));

const work: Record<RestoreKind, (ctx: RestoreContext, id: string) => Promise<void>> = {
	site: restoreSite,
	app: restoreApp,
	database: restoreDatabaseItem,
	docker: restoreDockerItem,
	folder: restoreFolder,
	panel: (ctx, id) => {
		const part = PANEL_PARTS.find((p) => p === id);
		if (!part) throw new Error(m.restore_error_gone());
		return restorePanelPart(ctx, part);
	},
	server: (ctx, id) => {
		const part = SERVER_PARTS.find((p) => p === id);
		if (!part) throw new Error(m.restore_error_gone());
		return putServerPart(part, serverCopyOf(ctx.archive.db), ctx);
	}
};

/**
 * Only databases and Docker have parts of their own. Everything else lies in the file snapshot: a
 * list of parts that is lost does not hold it back.
 */
const partsNeeded = (
	kind: RestoreKind,
	read: () => Promise<Set<string> | null>
): Promise<Set<string> | null> =>
	kind === 'database' || kind === 'docker' ? read() : read().catch(() => new Set<string>());

type Deps = {
	db?: Db;
	agent?: AgentLike;
	runners?: Runners;
	now?: () => Date;
	/** Saves what is there now before anything is replaced; without that nothing is. */
	saveFirst?: boolean;
	/** Takes that copy (tests give their own). */
	backUp?: typeof runBackup;
};
export const RESTORE_ITEM_JOB = 'backup.restore-item';

type Item = { kind: RestoreKind; id: string; newerImages?: boolean };
type Opened = {
	run: BackupRunRow;
	archive: Archive;
	actor: string;
	deps: Deps;
	emit: (line: string) => void;
	signal: AbortSignal;
	/** The repository's snapshots, read once for all the items of one restore. */
	listed: () => Promise<ResticSnapshot[]>;
	/** Folders that came back in this restore already. */
	folders?: ReadonlySet<string>;
};

/** Reads the snapshot list on first use only: a restore of many items asks the repository once. */
export function snapshotsOnce(
	run: BackupRunRow,
	deps: Deps
): (() => Promise<ResticSnapshot[]>) & { release: () => void } {
	let list: Promise<ResticSnapshot[]> | null = null;
	const read = () => {
		const db = deps.db ?? getDb();
		const repo = run.repoId ? getRepo(run.repoId, db) : null;
		if (!repo) return Promise.resolve([]);
		list ??= listSnapshots(repo, [], { db, agent: deps.agent }, undefined, true);
		// a failed read is tried again by the next item
		list.catch(() => (list = null));
		return list;
	};
	return Object.assign(read, {
		/** The restore is over: the list's memory is free for others. */
		release: () => void list?.then(releaseList, () => undefined)
	});
}

/** One item back in its place, as a run of its own; it is all there afterwards or all as before. */
type Placed = { ok: true; missing: string[] };
const place = (o: Opened, item: Item): Promise<Placed> =>
	touchesMail(`place:${item.kind}:${item.id}`)
		? holdMail(() => placeNow(o, item))
		: placeNow(o, item);

async function placeNow(o: Opened, item: Item): Promise<Placed> {
	const { run, archive, emit, deps } = o;
	const db = deps.db ?? getDb();
	const now = deps.now ?? (() => new Date());
	const repo = run.repoId ? getRepo(run.repoId, db) : null;
	const needsRepo = item.kind === 'database' || item.kind === 'docker';
	const all = needsRepo && repo ? await o.listed() : [];
	const kind = `place:${itemKey(item)}`;
	// a restore cut short earlier is taken back first: one journal at a time, and its folders may be
	// the ones this restore would set aside
	const agentOfPlace = deps.agent ?? defaultAgent;
	const before = await endInterruptedRestore({ db, agent: agentOfPlace });
	if (before?.failed.length)
		throw new Error(m.restore_error_pending({ steps: before.failed.join('; ') }));
	const journal = restoreJournal(kind, db, now);
	// a step is taken back here as it would be at the next start, unless the step says otherwise
	const undo = new Undo(journal, (step, done) =>
		takeBack(step, agentOfPlace, db, emit, deps.runners ?? defaultRunners, done)
	);
	const ctx: RestoreContext = {
		archive,
		db,
		a: agentOfPlace,
		restic: agentOf(deps),
		repo,
		snapshots: usableParts(
			sameBackup(
				all,
				run.snapshotId ?? '',
				await partsNeeded(item.kind, () =>
					partsOfBackup(all, run.snapshotId ?? '', {
						db,
						restic: agentOf(deps),
						a: agentOfPlace,
						repo
					})
				)
			)
		),
		actor: o.actor,
		newerImages: item.newerImages ?? false,
		stamp: releaseName(now()),
		emit,
		missing: [],
		folders: o.folders ?? new Set(),
		undo,
		finish: [],
		runners: deps.runners ?? defaultRunners
	};
	const { result } = await recorded(
		{ db, now, signal: o.signal },
		run.repoId ?? '',
		kind,
		'manual',
		async () => {
			try {
				await work[item.kind](ctx, item.id);
				await wholeOnDisk(ctx);
			} catch (e) {
				emit(`!! ${errMessage(e)}`);
				const failed = await undo.rollback(emit);
				// what could not be taken back stays written down: tried again at the next start and
				// before the next restore
				if (failed.length) journal.keep();
				// a journal that stays would take the restore back a second time at the next start
				else
					await journal
						.end()
						.catch((err: unknown) => log.error({ err }, 'restore: finished journal not removed'));
				if (failed.length)
					throw new Error(
						m.restore_error_undo({ error: errMessage(e), steps: failed.join('; ') }),
						{ cause: e }
					);
				throw e;
			} finally {
				invalidateListings();
			}
			// done: from here on nothing is taken back, whatever happens to the cleanup
			// the folders set aside go only once the end of the journal is on the disk
			const ended = await journal.end().then(
				() => null,
				(e: unknown) => errMessage(e)
			);
			const result: Placed = { ok: true, missing: ctx.missing };
			noteWarnings(ctx.missing);
			// what did not come back is part of the outcome: a line in the log alone is read by nobody
			const incomplete = ctx.missing.length
				? { status: 'warning' as const, error: ctx.missing.join(' ') }
				: {};
			if (ended === null) {
				for (const step of ctx.finish)
					await step().catch((e: unknown) => emit(`-- cleanup: ${errMessage(e)}`));
				return { result, record: { snapshotId: run.snapshotId, ...incomplete } };
			}
			// the restore is in place, but its end is not on the disk: the folders set aside stay, and
			// the admin hears that it did not end cleanly
			emit(`!! ${m.restore_unsettled({ error: ended })}`);
			notify(
				'restore.interrupted',
				{
					key: kind,
					severity: 'warning',
					title: say('restore_unsettled', { item: kind }),
					body: say('restore_unsettled_body', { error: ended }),
					data: { item: kind, error: ended }
				},
				{ db }
			);
			return {
				result,
				record: {
					snapshotId: run.snapshotId,
					status: 'warning' as const,
					error: [m.restore_unsettled({ error: ended }), ...ctx.missing].join(' ')
				}
			};
		}
	);
	return result;
}

export function restoreItem(run: BackupRunRow, item: Item, actor: string, deps: Deps = {}): Job {
	return startJob(
		RESTORE_ITEM_JOB,
		async (emit, signal) => {
			return besideNoBackup(emit, signal, () =>
				withArchive(
					run,
					(archive) =>
						afterSaving(run, [item], deps, emit, signal, async () => {
							const listed = snapshotsOnce(run, deps);
							const result = await place(
								{ run, archive, actor, deps, emit, signal, listed },
								item
							).finally(listed.release);
							emit('== done');
							return { ...result, kind: item.kind, id: item.id };
						}),
					deps.agent ?? defaultAgent
				)
			);
		},
		{ exclusive: true }
	);
}

/**
 * The restore itself, after a backup of what it replaces when that is asked for. Both are one piece
 * of work: no other backup or restore gets in between, what is replaced is held from before the
 * backup on, and what was changed in the panel while it was taken ends the restore instead of being lost.
 */
async function afterSaving<T>(
	run: BackupRunRow,
	items: readonly Item[],
	deps: Deps,
	emit: (line: string) => void,
	signal: AbortSignal,
	work: () => Promise<T>
): Promise<T> {
	const db = deps.db ?? getDb();
	const at = { db, a: deps.agent ?? defaultAgent };
	return holding(items, at, async () => {
		if (!deps.saveFirst) return work();
		const before = await stateOf(items, at);
		await saveCurrent(run, items, deps, emit, signal);
		if ((await stateOf(items, at)) !== before) throw new Error(m.restore_error_changed_meanwhile());
		return work();
	});
}

/**
 * The state a restore replaces, kept where it can be brought back from: a database as a dump on its
 * page, everything else as a backup of just that, with what it needs, whatever the plan includes.
 * The replaced one used to be deleted with nothing but a sentence in the window about it.
 */
async function saveCurrent(
	run: BackupRunRow,
	items: readonly Item[],
	deps: Deps,
	emit: (line: string) => void,
	signal: AbortSignal
): Promise<void> {
	const db = deps.db ?? getDb();
	/** Follows it, and stops it with this job. */
	const through = async (job: Job): Promise<void> => {
		const stop = (): void => void cancelJob(job.id);
		signal.addEventListener('abort', stop, { once: true });
		await follow(job, emit).finally(() => signal.removeEventListener('abort', stop));
		signal.throwIfAborted();
	};
	emit(`== ${m.restore_saving_first()}`);
	try {
		if (items.length === 1 && items[0].kind === 'database') {
			const row = getDatabase(items[0].id, db);
			if (row) await through(dumpDatabase(row, { db, agent: deps.agent, auto: 'load' }));
			return;
		}
		const repo = run.repoId ? getRepo(run.repoId, db) : null;
		await through(
			(deps.backUp ?? runBackup)('manual', {
				db,
				agent: deps.agent,
				// the disk the opened backup came from answers; else those of the plan
				...(repo ? { repoIds: [repo.id] } : {}),
				for: 'restore',
				scope: await scopeOf(items, { db, a: deps.agent ?? defaultAgent })
			})
		);
	} catch (e) {
		throw new Error(m.restore_error_save_first({ error: errMessage(e) }), { cause: e });
	}
}

/**
 * What comes first is what the rest needs: the panel's settings, the Git accounts sites and apps are
 * fetched with, databases and containers before the apps that use them, sites after the apps they
 * lead to. Checks, channels and tasks come last, so nothing is watched or run half restored.
 */
const ORDER: readonly (RestoreKind | `panel:${PanelPart}`)[] = [
	'panel:settings',
	'panel:git',
	'panel:templates',
	// before what uses them
	'folder',
	'database',
	'docker',
	'app',
	'site',
	// the wildcard certificates of the sites that are there now
	'panel:dns',
	'panel:mail',
	'panel:vpn',
	'panel:notifications',
	'panel:uptime',
	'panel:tasks'
];
export const inOrder = <T extends { kind: RestoreKind; id: string }>(items: readonly T[]): T[] => {
	const rank = (i: T) =>
		ORDER.findIndex((o) => o === i.kind || (i.kind === 'panel' && o === `panel:${i.id}`));
	return items
		.map((i, at) => ({ i, at }))
		.sort((a, b) => rank(a.i) - rank(b.i) || a.at - b.at)
		.map(({ i }) => i);
};

/**
 * Everything of an opened backup, one after the other. One that fails is put back as it was and the
 * rest goes on: on a new server nine of ten are worth more than none. A stop ends it between two.
 */
export function restoreAll(
	run: BackupRunRow,
	items: readonly (Item & { name: string })[],
	actor: string,
	deps: Deps = {}
): Job {
	return startJob(
		RESTORE_ITEM_JOB,
		async (emit, signal) => {
			return besideNoBackup(emit, signal, () =>
				withArchive(
					run,
					(archive) =>
						afterSaving(run, items, deps, emit, signal, async () => {
							const failed: string[] = [];
							const missing: string[] = [];
							const folders = new Set<string>();
							const list = inOrder(items);
							const listed = snapshotsOnce(run, deps);
							for (const [n, item] of list.entries()) {
								if (signal.aborted) {
									listed.release();
									throw new Error(JOB_STOPPED);
								}
								emit(`== ${n + 1}/${list.length} ${item.name}`);
								await place(
									{ run, archive, actor, deps, emit, signal, listed, folders },
									item
								).then(
									(placed) => {
										missing.push(...placed.missing);
										if (item.kind === 'folder') folders.add(item.id);
									},
									(e: unknown) => {
										failed.push(`${item.name}: ${errMessage(e)}`);
									}
								);
							}
							listed.release();
							emit(
								m.restore_all_summary({ done: list.length - failed.length, total: list.length })
							);
							if (missing.length) emit(m.restore_all_missing({ list: missing.join(' ') }));
							if (failed.length)
								throw new Error(m.restore_all_failed({ list: failed.join(' · ') }));
							return { ok: true, missing };
						}),
					deps.agent ?? defaultAgent
				)
			);
		},
		{ exclusive: true, cancellable: true }
	);
}
