// What one backup takes, and in which order: files, databases, what has to stand still for it, and
// what should be in it and is not.
import { depotExcludes } from '#lib/server/depot/store.js';
import { LISTED_TAG, PARTIAL_TAG, scopeTag } from '#lib/backups.js';
import { listApps } from '#lib/server/apps/apps.js';
import { appDatabases } from '#lib/server/apps/deploy-db.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { pause, pauseTargets } from '#lib/server/backup/backup-pause.js';
import { type BackupRepo, listRepos } from '#lib/server/backup/backup-repos.js';
import type { Run } from '#lib/server/backup/backup-runs.js';
import {
	databaseStdin,
	dbTag,
	filesSelection,
	liveReleases,
	scopeSelection,
	sqliteRoots
} from '#lib/server/backup/backup-selection.js';
import { getPlan } from '#lib/server/backup/backup-plan.js';
import {
	forgetWarm,
	takeSource,
	warmCopy,
	StaysStill,
	whileRunning,
	withSqlite
} from '#lib/server/backup/backup-sources.js';
import type { BackupWriter } from '#lib/server/backup/backup-writer.js';
import { partLabel } from '#lib/server/backup/part-labels.js';
import { signInTo } from '#lib/server/databases/connection.js';
import { DatabaseBusyError, shareDatabase } from '#lib/server/databases/holds.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { assertAnswers, DUMP_STALL_MS } from '#lib/server/databases/standstill.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { dirname } from 'node:path';

/** What one backup takes, chosen before anything is touched. */
export function chooseSources(run: Run) {
	const { db, only } = run;
	const plan = getPlan(db);
	const live = liveReleases(db);
	const held = pauseTargets(
		[
			...plan.pause,
			// what must be whole stands still for the copy where no dump can be taken of it
			...(run.policy.pausesLiveData ? run.docker.filter((s) => s.live?.length).map(sourceTag) : [])
		],
		only || !plan.includeApps ? [] : listApps(db),
		run.docker
	);
	// folders with a database that is dumped: a copy of the live files would only mislead
	const folders = run.docker.flatMap((s) => s.databases.flatMap((d) => d.folders ?? []));
	const selection = only
		? scopeSelection(only.folders, listRepos(db), live)
		: filesSelection(plan, listRepos(db), live, depotExcludes(db));
	const sqlite = only
		? {
				roots: [...only.folders],
				exclude: [...new Set(live.map((dir) => dirname(dir)))],
				keep: [...live]
			}
		: sqliteRoots({ ...plan, exclude: [...plan.exclude, ...depotExcludes(db)] }, live);
	const listed = only
		? only.databases
		: plan.includeDatabases
			? listDatabases(db).filter((d) => d.movedTo === null)
			: [];
	// one whose image never came has no container and no data: it made every backup incomplete
	for (const d of listed) if (!d.made) run.emit(`db ${d.name}: not set up yet, nothing to back up`);
	return {
		plan,
		held,
		holds: held.apps.length + held.docker.length > 0,
		paths: selection.paths,
		exclude: [...selection.exclude, ...folders.map((f) => `${f}/*`)],
		sqlite: { ...sqlite, exclude: [...sqlite.exclude, ...folders] },
		databases: listed.filter((d) => d.made),
		/** The databases of the apps that stop: saved while they stand still. */
		own: new Set(held.apps.flatMap((row) => appDatabases(row, db).map((d) => d.id)))
	};
}

type Sources = ReturnType<typeof chooseSources>;

export const takeFiles = (
	run: Run,
	{ attempt }: BackupWriter,
	from: Sources,
	parent: string | null = null
) =>
	withSqlite(run, from.sqlite, (copies, notes) =>
		attempt(
			'files',
			'files',
			{
				paths: [...new Set([...from.paths, ...copies])],
				exclude: from.exclude,
				// what it is of, or the backups of two stacks made one series in retention
				tags: ['files', LISTED_TAG, ...(run.only ? [PARTIAL_TAG, scopeTag(run.only.name)] : [])]
			},
			{ files: true, notes, parent }
		)
	);

/** `waitMs`: how long work on the database is waited for; not long while its app stands still. */
export function takeDatabase(
	run: Run,
	{ attempt, mark }: BackupWriter,
	row: DatabaseRow,
	waitMs?: number
) {
	const s = databaseStdin(row);
	const dump = async () => {
		await whileRunning(
			run,
			row,
			() =>
				attempt(
					dbTag(row.id),
					`db ${row.name}`,
					{
						paths: [],
						exclude: [],
						tags: ['db', dbTag(row.id)],
						stdinCommand: s.command,
						stdinEnv: s.env,
						stdinFilename: s.filename,
						stallMs: DUMP_STALL_MS
					},
					{ ready: () => assertAnswers(run.a, signInTo(row), run.signal) }
				),
			() => {
				mark(partLabel.notStopped(row.name), 'warning', true);
			}
		);
	};
	return shareDatabase(row.id, run.signal, dump, { waitMs }).catch((e: unknown) => {
		if (!(e instanceof DatabaseBusyError || e instanceof StaysStill)) throw e;
		run.emit(`db ${row.name}: ${e.message}`);
		const label = e instanceof StaysStill ? partLabel.databaseWaits : partLabel.databaseBusy;
		mark(label(row.name), 'failed');
	});
}

/** What is saved while the chosen apps stand still. */
export async function takeStopped(
	repo: BackupRepo,
	run: Run,
	writer: BackupWriter,
	from: Sources,
	/** Told also when the copy broke off: how long they stood is in the record either way. */
	stoodStill: (downtime: string) => void
): Promise<void> {
	const { held } = from;
	// everything is read once while the apps run; what is left for the stop is what changed since
	const warm = await warmCopy(repo, run, {
		paths: [
			...from.paths,
			...held.docker.flatMap((s) => {
				const dumped = new Set(s.databases.flatMap((d) => d.volumes));
				return s.volumes.filter((v) => !dumped.has(v.name)).map((v) => v.path);
			})
		],
		exclude: from.exclude
	});
	const stop = await pause(held, { db: run.db, agent: run.host, emit: run.emit, now: run.now });
	try {
		await takeFiles(run, writer, from, warm);
		for (const row of from.databases.filter((d) => from.own.has(d.id)))
			await takeDatabase(run, writer, row, 30_000);
		// after the time limit the services run again: their copies are taken live
		for (const source of held.docker)
			await takeSource(run, writer, source, {
				...{ stopped: true, ranAgain: stop.cut(), parent: warm }
			});
	} finally {
		const { seconds, cut, failed } = await stop.end();
		// the admin has to hear of it: the backup does not count as a good one
		for (const name of failed) writer.mark(partLabel.notStarted(name), 'failed');
		stoodStill(
			`chosen apps stopped for ${seconds} s${cut ? ' (time limit: started before the copy was done)' : ''}`
		);
		// the apps ran again while they were copied: not a whole backup, retention keeps the last one
		if (cut) writer.mark(partLabel.stopTooLong(), 'failed');
	}
	if (warm) await forgetWarm(repo, run, warm);
}

/**
 * A restore replaces the volumes of a stack, and this backup would have to bring them back: a
 * database copied as files is none. Only of the volumes (a folder outside stays as it is), of what no
 * dump holds, and only where the administrator is offered to accept it (backup-gaps.ts).
 */
function noteUnseen(run: Run, mark: BackupWriter['mark']): void {
	const plan = getPlan(run.db);
	for (const s of run.docker) {
		const dumped = new Set(s.databases.flatMap((d) => d.volumes));
		for (const { name, path } of s.volumes) {
			if (dumped.has(name) || !s.unseen?.includes(path)) continue;
			run.emit(`!! docker ${s.name}: ${path} was not looked through for databases`);
			if (plan.includeDocker && !plan.accepted.includes(`unseen:${path}`))
				mark(partLabel.unseen(s.name, path), 'warning');
		}
	}
}

/** What should be in the backup and is not, or not as it is now. */
export function noteMissing(run: Run, { mark }: BackupWriter): void {
	// the server's own settings: a part that was not read is in this backup as it was before
	const { policy, unread } = run;
	if (unread.settings.length)
		mark(
			partLabel.settings(unread.settings.length),
			run.only?.settings === 'needed' ? 'failed' : 'warning',
			// (the update of an app changes none of them: no reason to refuse it)
			policy.forgivesOthers
		);
	// a disk or a folder of what is saved that is not: a backup without it is no clean one
	// (before the update of an app it is told and not refused: it may be a library of films)
	for (const path of run.missed) {
		if (policy.forgivesOthers) run.emit(`!! not in this backup, or not surely whole: ${path}`);
		mark(partLabel.notCovered(path), 'warning', policy.forgivesOthers);
	}
	if (policy.tellsUnseen) noteUnseen(run, mark);
	// nobody knows then what else should be in it
	if (unread.gaps) mark(partLabel.gapsUnread(), 'warning', true);
	// what lies in the folders was not looked at: a database among them may be there as files only
	if (unread.kinds !== undefined) {
		run.emit(`the data in the volumes could not be told apart: ${unread.kinds}`);
		mark(partLabel.kindsUnread(), 'failed');
	}
	// Docker could not be read: that part is missing, not skipped
	if (unread.docker !== undefined) {
		run.emit(`docker failed: ${unread.docker}`);
		mark(partLabel.docker(), 'failed');
	}
}
