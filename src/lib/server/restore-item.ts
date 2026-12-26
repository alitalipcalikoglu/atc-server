// Puts one item of an opened backup back where it belongs: checks first, the current one is set
// aside, the one from the backup takes its place with its records and links, and only when it works
// is the old one deleted. Anything that fails on the way brings the old state back.
import { besideNoBackup } from '#lib/server/backup-gate.js';
import { releaseList } from '#lib/server/snapshot-list.js';
import { errMessage } from '#lib/server/error-text.js';
import { log } from '#lib/server/log.js';
import { randomUUID } from 'node:crypto';
import { withArchive, type Archive } from '#lib/server/archive.js';
import { getRepo, type BackupRepo } from '#lib/server/backup-repos.js';
import {
	agentOf,
	listSnapshots,
	recorded,
	type AgentLike,
	type BackupRunRow,
	partsOf,
	RESTORE_DIR
} from '#lib/server/backups.js';
import { recordSet } from '#lib/server/backup-sets.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { releaseName } from '#lib/server/deploy.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { invalidateListings } from '#lib/server/files-view.js';
import {
	defaultAgent,
	defaultRunners,
	wholeOnDisk,
	type RestoreContext
} from '#lib/server/restore-context.js';
import { restoreDatabaseItem, restoreDockerItem } from '#lib/server/restore-docker.js';
import { restoreApp, restoreSite } from '#lib/server/restore-files.js';
import { restorePanelPart } from '#lib/server/restore-panel.js';
import { Undo } from '#lib/server/undo.js';
import {
	endInterruptedRestore,
	restoreJournal,
	takeBack,
	touchesMail
} from '#lib/server/restore-journal.js';
import { holdMail } from '#lib/server/mail/turn.js';
import { JOB_STOPPED } from '#lib/jobs.js';
import { putServerPart, serverCopyOf } from '#lib/server/server-copy.js';
import { PANEL_PARTS, SERVER_PARTS, type PanelPart, type RestoreKind } from '#lib/restore.js';
import { damagedDump, LISTED_TAG } from '#lib/backups.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import type { Runners } from '#lib/server/deploy-jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import {
	MANIFEST_FILE,
	MANIFEST_READ_MAX,
	MANIFEST_TAG,
	manifestFor,
	manifestParts,
	manifestStatus
} from '#lib/backup-manifest.js';

/**
 * What was saved together with a file snapshot. `parts`: the snapshots the panel recorded for that
 * backup (`partsOf`); without that record a backup starts with the files, then the databases and
 * Docker follow until the next one starts. Repositories may be shared by several servers.
 */
export function sameBackup(
	all: readonly ResticSnapshot[],
	filesId: string,
	parts: ReadonlySet<string> | null = null
): ResticSnapshot[] {
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	const files = all.find((s) => s.id === filesId);
	if (!files) return [];
	// a part saved late (a slow dump, a clock change) or a backup started on another server in
	// between does not move it to the wrong backup
	if (parts) return all.filter((s) => parts.has(s.id));
	const ours = all.filter((s) => s.hostname === files.hostname);
	const next = Math.min(
		...ours.filter((s) => s.tags.includes('files') && at(s) > at(files)).map(at)
	);
	return ours.filter((s) => !s.tags.includes('files') && at(s) >= at(files) && at(s) < next);
}

/** The backup names a list of its parts that is not in the repository: its parts are not known. */
export class PartsLost extends Error {
	constructor() {
		super(m.restore_error_parts_lost());
	}
}

/** Lists read out of the repository at once, at most (review: a page of many asked all at once). */
const MANIFEST_READS_AT_ONCE = 2;
/** Reads waiting for their turn, at most; one more is refused (as a list not readable now). */
export const MANIFEST_READS_WAITING = 16;
let reading = 0;
const readQueue: (() => void)[] = [];
async function readTurn<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	if (reading >= MANIFEST_READS_AT_ONCE) {
		if (readQueue.length >= MANIFEST_READS_WAITING)
			throw new Error('too many lists of parts are waiting to be read');
		signal?.throwIfAborted();
		await new Promise<void>((go, no) => {
			const turn = () => {
				signal?.removeEventListener('abort', leave);
				go();
			};
			// review: whoever asked gave up (the page answered without it): it leaves the queue
			const leave = () => {
				const i = readQueue.indexOf(turn);
				if (i >= 0) readQueue.splice(i, 1);
				no(signal?.reason instanceof Error ? signal.reason : new Error('given up'));
			};
			readQueue.push(turn);
			signal?.addEventListener('abort', leave, { once: true });
		});
	} else reading++;
	try {
		return await work();
	} finally {
		const next = readQueue.shift();
		if (next) next();
		else reading--;
	}
}

/** Lists read lately: a few, for a while; a list that could not be read is asked for again. */
const MANIFEST_CACHE_MAX = 64;
const MANIFEST_CACHE_MS = 10 * 60_000;
const manifests = new Map<
	string,
	{ at: number; parts: Promise<Set<string> | null>; settled: boolean }
>();
/** Tests: the panel started again. */
export const forgetManifests = (): void => manifests.clear();

/**
 * The snapshots of the backup a file snapshot belongs to: as the panel recorded them, otherwise as
 * the list the backup wrote into the repository says (another server's backup, a lost panel);
 * null when neither is there, and the parts are matched by their time.
 */
export function partsOfBackup(
	all: readonly ResticSnapshot[],
	filesId: string,
	{
		db,
		restic,
		a,
		repo,
		signal,
		complete = false
	}: {
		db: Db;
		restic: AgentLike;
		a: AgentLike;
		repo: Pick<BackupRepo, 'id' | 'spec'> | null;
		/** Whoever asks gave up: a read still waiting for its turn leaves the queue. */
		signal?: AbortSignal;
		/** `all` is every snapshot of the repository: a part it lacks is gone, not past its end. */
		complete?: boolean;
	}
): Promise<Set<string> | null> {
	const known = repo ? partsOf(repo.id, filesId, db) : null;
	const files = all.find((s) => s.id === filesId);
	if (known || !files || !repo) return Promise.resolve(known);
	const key = `${repo.id}:${filesId}:${complete ? 'all' : 'some'}`;
	const now = Date.now();
	for (const [k, v] of manifests)
		if (v.settled && now - v.at > MANIFEST_CACHE_MS) manifests.delete(k);
	const cached = manifests.get(key);
	if (cached) return cached.parts;
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	// since 1.45.0 the list is named after its file snapshot; one written before is found by its
	// time: the first ones after the file snapshot, of the same server
	const named = manifestFor(all, files);
	// review: a server that names its lists wrote one for this backup too: without it the parts are
	// not guessed by their time, they could be another backup's
	// review: the file snapshot says so itself (since 1.47.0), whatever happened to older lists
	const naming =
		!named &&
		(files.tags.includes(LISTED_TAG) ||
			all.some(
				(s) =>
					s.tags.includes(MANIFEST_TAG) &&
					s.hostname === files.hostname &&
					at(s) <= at(files) &&
					s.paths.some((p) => p !== `/${MANIFEST_FILE}` && p.startsWith('/atc-backup-manifest-'))
			));
	if (naming) return Promise.reject(new PartsLost());
	const candidates = named
		? [{ s: named.list, path: named.path }]
		: all
				.filter(
					(s) =>
						s.tags.includes(MANIFEST_TAG) &&
						s.paths.includes(`/${MANIFEST_FILE}`) &&
						s.hostname === files.hostname &&
						at(s) >= at(files)
				)
				.sort((x, y) => at(x) - at(y))
				.slice(0, 3)
				.map((s) => ({ s, path: `/${MANIFEST_FILE}` }));
	let unreadable = false;
	const read = async (): Promise<Set<string> | null> => {
		for (const { s, path } of candidates) {
			// review: a file of its own; two reads of one list (the page and retention, or one
			// repository and its copy) would remove each other's
			const file = `${RESTORE_DIR()}/manifest-${s.id.slice(0, 16)}-${randomUUID()}.json`;
			try {
				await restic.call(
					'restic.dump',
					{ repo: repo.spec, snapshot: s.id, path, outFile: file },
					{ timeoutMs: 120_000 }
				);
				const { content } = await a.call(
					'fs.read',
					{ path: file, maxBytes: MANIFEST_READ_MAX },
					{ timeoutMs: 20_000 }
				);
				const listed = manifestParts(content, filesId, all);
				if (listed) {
					// read once: kept with the backups this panel made. Review: a part the list names
					// that is gone makes the backup partial, whatever the list says of it; one that may
					// only be past the end of a cut list leaves it unknown, and it is read again with
					// the whole list (retention), not written down short of it
					if (listed.missing === 0 || complete)
						recordSet(
							repo.id,
							filesId,
							[...listed.found],
							// a repaired part lacks what could not be read
							listed.missing ||
								all.some((x) => x.original && (x.id === filesId || listed.found.has(x.id)))
								? 'partial'
								: manifestStatus(content),
							db
						);
					return listed.found;
				}
			} catch {
				// unreadable (the repository away for a moment): the next one, or the older way, and
				// asked for again next time
				unreadable = true;
			} finally {
				await a.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
			}
		}
		return null;
	};
	const found = readTurn(read, signal).then((parts) => {
		if (!parts && unreadable) manifests.delete(key);
		// a named list that could not be read is not replaced by a guess either
		if (!parts && named)
			throw unreadable ? new Error(m.restore_error_parts_lost()) : new PartsLost();
		return parts;
	});
	const entry = { at: now, parts: found, settled: false };
	found.then(
		() => void (entry.settled = true),
		() => manifests.delete(key)
	);
	manifests.set(key, entry);
	// review: only a read that ended makes room; one still running is shared, never asked twice
	for (const [k, v] of manifests) {
		if (manifests.size <= MANIFEST_CACHE_MAX) break;
		if (v.settled) manifests.delete(k);
	}
	return found;
}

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
	const same = (s: ResticSnapshot) =>
		s.tags.length === snapshot.tags.length && snapshot.tags.every((t) => s.tags.includes(t));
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
	panel: (ctx, id) => {
		const part = PANEL_PARTS.find((p) => p === id);
		if (!part) throw new Error(m.restore_error_gone());
		return restorePanelPart(ctx, part);
	},
	server: (ctx, id) => {
		const part = SERVER_PARTS.find((p) => p === id);
		if (!part) throw new Error(m.restore_error_gone());
		return putServerPart(part, serverCopyOf(ctx.archive.db), ctx.emit);
	}
};

/**
 * Only databases and Docker have parts of their own. Everything else lies in the file snapshot: a
 * list of parts that is lost does not hold it back (audit 2026-12-26).
 */
const partsNeeded = (
	kind: RestoreKind,
	read: () => Promise<Set<string> | null>
): Promise<Set<string> | null> =>
	kind === 'database' || kind === 'docker' ? read() : read().catch(() => new Set<string>());

type Deps = { db?: Db; agent?: AgentLike; runners?: Runners; now?: () => Date };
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
const place = (o: Opened, item: Item): Promise<{ ok: true }> =>
	touchesMail(`place:${item.kind}:${item.id}`)
		? holdMail(() => placeNow(o, item))
		: placeNow(o, item);

async function placeNow(o: Opened, item: Item): Promise<{ ok: true }> {
	const { run, archive, emit, deps } = o;
	const db = deps.db ?? getDb();
	const now = deps.now ?? (() => new Date());
	const repo = run.repoId ? getRepo(run.repoId, db) : null;
	const needsRepo = item.kind === 'database' || item.kind === 'docker';
	const all = needsRepo && repo ? await o.listed() : [];
	const kind = `place:${item.kind}:${item.id}`;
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
			if (ended === null) {
				for (const step of ctx.finish)
					await step().catch((e: unknown) => emit(`-- cleanup: ${errMessage(e)}`));
				return { result: { ok: true as const }, record: { snapshotId: run.snapshotId } };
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
				result: { ok: true as const },
				record: {
					snapshotId: run.snapshotId,
					status: 'warning' as const,
					error: m.restore_unsettled({ error: ended })
				}
			};
		}
	);
	return result;
}

export function restoreItem(run: BackupRunRow, item: Item, actor: string, deps: Deps = {}): Job {
	return startJob(
		RESTORE_ITEM_JOB,
		(emit, signal) =>
			besideNoBackup(emit, signal, () =>
				withArchive(
					run,
					async (archive) => {
						const listed = snapshotsOnce(run, deps);
						const result = await place(
							{ run, archive, actor, deps, emit, signal, listed },
							item
						).finally(listed.release);
						emit('== done');
						return result;
					},
					deps.agent ?? defaultAgent
				)
			),
		{ exclusive: true }
	);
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
		(emit, signal) =>
			besideNoBackup(emit, signal, () =>
				withArchive(
					run,
					async (archive) => {
						const failed: string[] = [];
						const list = inOrder(items);
						const listed = snapshotsOnce(run, deps);
						for (const [n, item] of list.entries()) {
							if (signal.aborted) {
								listed.release();
								throw new Error(JOB_STOPPED);
							}
							emit(`== ${n + 1}/${list.length} ${item.name}`);
							await place({ run, archive, actor, deps, emit, signal, listed }, item).catch(
								(e: unknown) => {
									failed.push(`${item.name}: ${errMessage(e)}`);
								}
							);
						}
						listed.release();
						emit(m.restore_all_summary({ done: list.length - failed.length, total: list.length }));
						if (failed.length) throw new Error(m.restore_all_failed({ list: failed.join(' · ') }));
						return { ok: true };
					},
					deps.agent ?? defaultAgent
				)
			),
		{ exclusive: true, cancellable: true }
	);
}
