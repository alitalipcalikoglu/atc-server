// Backups: a cron plan that backs up the panel data, hosted apps, sites and managed databases to
// every chosen repository (backup-repos.ts), retention per tag group and a weekly check. Runs are
// recorded in `backup_run`. All of it happens in background jobs without a time limit; the agent runs
// restic as a low-priority worker. Under ATC_E2E_FAKE_STATS=1 backup-fake.ts stands in for the agent.
import {
	type BackupPurpose,
	type BackupScope,
	POLICIES
} from '#lib/server/backup/backup-purpose.js';
import { partLabel } from '#lib/server/backup/part-labels.js';
import type { BackupPlan, BackupRunRow } from '#lib/server/backup/backup-types.js';
import { readGaps } from '#lib/server/backup/backup-gaps.js';
import { besideNoBackup } from '#lib/server/backup/backup-gate.js';
import { config } from '#lib/server/config.js';
import { needRoom } from '#lib/server/platform/room.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import {
	gapWarns,
	PARTIAL_TAG,
	LISTED_TAG,
	scopeTag,
	staleHours,
	STALE_HOURS
} from '#lib/backups.js';
import { type DockerSource, sourceTag } from '#lib/server/backup/backup-docker.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';
import { appDatabases } from '#lib/server/apps/deploy-db.js';
import { backupRun, setting } from '#lib/server/db/schema.js';
import { copyServerSettings } from '#lib/server/backup/server-copy.js';
import { dirname } from 'node:path';
import { encryptSecret } from '#lib/server/crypto.js';
import { eq, and, inArray, desc, isNull, or } from 'drizzle-orm';
import { fire } from '#lib/server/notify/events.js';
import {
	getPlan,
	liveReleases,
	filesSelection,
	scopeSelection,
	sqliteRoots,
	databaseStdin,
	dbTag,
	pruneDue,
	markPruned,
	listDockerSources,
	agentOf,
	backupHooks
} from '#lib/server/backup/backup-selection.js';
import { isValidCron, hoursBetween, parseCron } from '#lib/server/platform/cron.js';
import { keepWholeBackups } from '#lib/server/backup/retention-run.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { releaseList } from '#lib/server/backup/snapshot-list.js';
import { listApps } from '#lib/server/apps/apps.js';
import { ensureDefaultRepo } from '#lib/server/backup/backup-connect.js';
import { remoteDiskOf, uploadsLeft } from '#lib/server/backup/backup-uploads.js';
import { rehearse, type Rehearsal } from '#lib/server/backup/backup-rehearsal.js';
import {
	endInterruptedStarts,
	lastSources,
	pauseTargets,
	pause
} from '#lib/server/backup/backup-pause.js';
import { setStatus } from '#lib/server/backup/backup-sets.js';
import { say } from '#lib/server/notify/text.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { type BackupRepo, listRepos, describeRepo } from '#lib/server/backup/backup-repos.js';
import { signInTo } from '#lib/server/databases/connection.js';
import { DatabaseBusyError, shareDatabase } from '#lib/server/databases/holds.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { assertAnswers, DUMP_STALL_MS } from '#lib/server/databases/standstill.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { type Job, startJob, untilDone } from '#lib/server/platform/jobs.js';
import {
	type Run,
	openRun,
	backupKind,
	backupOutcome,
	message,
	recorded,
	progressLines,
	closeRun,
	STOPPED,
	partsLog,
	inTurn,
	type Deps,
	depsOf,
	chosen,
	snapshotPanelDb,
	pruneRuns
} from '#lib/server/backup/backup-runs.js';
import {
	takeImages,
	takeSource,
	forgetWarm,
	warmCopy,
	whileRunning,
	withSqlite
} from '#lib/server/backup/backup-sources.js';
import { backupWriter, type BackupWriter, Unreachable } from '#lib/server/backup/backup-writer.js';
import { setSetting } from '#lib/server/settings.js';

/** What one backup takes, chosen before anything is touched. */
function chooseSources(run: Run) {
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
		: filesSelection(plan, listRepos(db), live);
	const sqlite = only
		? {
				roots: [...only.folders],
				exclude: [...new Set(live.map((dir) => dirname(dir)))],
				keep: [...live]
			}
		: sqliteRoots(plan, live);
	const listed = only ? only.databases : plan.includeDatabases ? listDatabases(db) : [];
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

const takeFiles = (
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
function takeDatabase(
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
		if (!(e instanceof DatabaseBusyError)) throw e;
		run.emit(`db ${row.name}: ${e.message}`);
		mark(partLabel.databaseBusy(row.name), 'failed');
	});
}

/** What is saved while the chosen apps stand still. */
async function takeStopped(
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
function noteMissing(run: Run, { mark }: BackupWriter): void {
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

/**
 * On a remote disk the backup is there only when the disk has taken all of it: until then it lies in
 * the cache of the mount, on this server. How many files still wait.
 */
async function waitForUploads(repo: BackupRepo, run: Run, writer: BackupWriter): Promise<number> {
	const disk = remoteDiskOf(repo.spec, run.db);
	if (disk === null || backupOutcome(writer.parts) === 'failed') return 0;
	const waiting = await uploadsLeft(disk, { a: run.a, signal: run.signal, emit: run.emit });
	if (waiting > 0) {
		run.emit(`${waiting} files are not on the remote disk yet: the backup is not whole there`);
		writer.mark(partLabel.upload(waiting), 'warning');
	}
	return waiting;
}

/**
 * Files, databases and retention of one repository, written down as one `backup` record with the
 * outcome (success, partial, failed) beside the record of every part. Returns what failed, and before
 * a restore also what was saved with a warning.
 */
async function backupTo(repo: BackupRepo, run: Run): Promise<string[]> {
	const { db, signal } = run;
	const summary = openRun(db, repo.id, backupKind(run.only?.name), run.trigger, run.now());
	// Before anything is paused or copied: a backup must not take the server's last space. With the
	// run written down, so that the repository has its failed backup in the list and its notice
	// (before: it failed before that, and the backup to another repository hid it).
	try {
		await needRoom(config.DATA_DIR, ...(repo.spec.kind === 'local' ? [repo.spec.path] : []));
	} catch (e) {
		closeRun(
			db,
			summary,
			{ status: 'failed', error: message(e), bytes: 0, files: 0, log: message(e) },
			run.now()
		);
		throw e;
	}
	let retention = 'retention not run';
	let downtime: string | null = null;
	let broken: string | null = null;
	const writer = backupWriter(repo, run, summary);
	const { parts, failedLabels, unsoundLabels } = writer;
	try {
		const from = chooseSources(run);
		if (from.holds) await takeStopped(repo, run, writer, from, (said) => (downtime = said));
		else await takeFiles(run, writer, from);
		for (const row of from.databases)
			if (!from.holds || !from.own.has(row.id)) await takeDatabase(run, writer, row);
		noteMissing(run, writer);
		for (const source of run.docker)
			if (!from.held.docker.includes(source)) await takeSource(run, writer, source);
		await takeImages(run, writer);
		await writer.writeManifest();
		const waiting = await waitForUploads(repo, run, writer);
		const outcome = backupOutcome(parts);
		// what this backup is, before it is weighed against the others
		const files = writer.filesId();
		if (files) setStatus(repo.id, files, outcome, db);
		retention = await applyRetention(repo, run, from.plan.policy, { outcome, waiting });
		signal.throwIfAborted();
	} catch (e) {
		broken = e instanceof Unreachable ? null : message(e);
		throw e;
	} finally {
		// something outside the parts broke: what is left of them does not make a whole backup
		const whole = backupOutcome(parts);
		const outcome = broken !== null && (whole === 'ok' || whole === 'warning') ? 'failed' : whole;
		const failed = [...failedLabels(), ...(broken !== null ? [broken] : [])];
		const status = signal.aborted ? 'failed' : outcome;
		const files = writer.filesId();
		if (files) setStatus(repo.id, files, status, db);
		closeRun(
			db,
			summary,
			{
				status,
				error: signal.aborted ? STOPPED : failed.length ? failed.join(', ') : null,
				bytes: 0,
				files: parts.length,
				log: partsLog(parts, retention, downtime)
			},
			run.now()
		);
	}
	// a restore or a new version follows and changes what was saved: a warning is no detail then
	return run.policy.warningsFail ? unsoundLabels() : failedLabels();
}
/**
 * Retention runs after every backup that got this far. One with warnings or with a part missing
 * counts as such: the policy keeps the whole ones among themselves as well (keptBackups), so a
 * worse backup never pushes the last whole one out of the window. It used to be skipped after
 * anything but a whole backup: where every night has a warning, nothing was ever let go.
 * What was done, as a line of the record; a retention that fails is told there and ends nothing.
 */
async function applyRetention(
	repo: BackupRepo,
	run: Run,
	policy: BackupPlan['policy'],
	{ outcome, waiting }: { outcome: ReturnType<typeof backupOutcome>; waiting: number }
): Promise<string> {
	const { db, a, emit, signal, trigger } = run;
	const skipped = (why: string): string => {
		emit(`retention skipped: ${why}`);
		return `retention skipped: ${why}`;
	};
	// nothing was added: there is nothing to make room for
	if (outcome === 'failed') return skipped('nothing was saved, older snapshots are all kept');
	if (!run.policy.retention) return skipped('a restore follows, nothing it may need goes');
	// the new backup is not there yet: the older ones are what the remote disk has
	if (waiting > 0) return skipped('the remote disk has not received the backup yet');
	const prune = pruneDue(db, repo.id, run.now());
	emit(prune ? 'apply retention and prune' : 'apply retention');
	return recorded(run, repo.id, 'forget', trigger, async () => {
		const r = await keepWholeBackups(repo, policy, prune, { db, a, signal, emit });
		// nothing let go, nothing pruned: the week's prune is still due
		if (r.pruned) markPruned(db, repo.id, run.now());
		emit(`retention: kept ${r.kept}, removed ${r.removed}`);
		return { result: r, record: { log: `kept ${r.kept}, removed ${r.removed}` } };
	}).then(
		({ result: r }) => `retention: kept ${r.kept}, removed ${r.removed}`,
		(e: unknown) => {
			emit(`retention failed: ${message(e)}`);
			return `retention failed: ${message(e)}`;
		}
	);
}

/** Runs `work` for every repository in turn; one that fails does not stop the others. */
async function eachRepo(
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

type Targets = {
	/** Which repositories; without it the scheduled ones. */
	repoIds?: readonly string[];
};

/** What the backup is limited to; undefined: everything the plan says. */
function scopeOfPurpose(purpose: BackupPurpose, includeData: boolean): BackupScope | undefined {
	if (purpose.for === 'restore') return purpose.scope;
	if (purpose.for !== 'update') return undefined;
	return {
		name: purpose.stack,
		folders: [`${STACKS_DIR()}/${purpose.stack}`],
		databases: [],
		docker: new Set([`stack:${purpose.stack}`]),
		settings: includeData
	};
}

/** Docker's part of the backup, and why it could not be read or told apart. */
async function readDocker(
	db: Db,
	deps: Deps,
	stack: string | undefined,
	only: BackupScope | undefined
): Promise<{ docker: DockerSource[]; error?: string; kinds?: string }> {
	if (!(only ? only.docker.size > 0 : getPlan(db).includeDocker)) return { docker: [] };
	let error: string | undefined;
	let kinds: string | undefined;
	const all = await (deps.docker ?? listDockerSources)(db, stack, (why) => (kinds = why)).catch(
		(e: unknown) => {
			// not skipped in silence: the Docker part counts as failed
			error = message(e);
			return [];
		}
	);
	if (only && error !== undefined) throw new Error(`docker could not be read: ${error}`);
	const docker = only ? all.filter((s) => only.docker.has(sourceTag(s))) : all;
	if (stack && docker.length === 0) throw new Error(`stack ${stack} not found`);
	return { docker, error, kinds };
}

/**
 * The copy of the panel database every backup takes. The list of Docker's sources travels in it: a
 * restore has to know what belongs together.
 */
async function copyRecords(
	db: Db,
	deps: Deps,
	only: BackupScope | undefined,
	read: { docker: DockerSource[]; error?: string },
	emit: (line: string) => void
): Promise<void> {
	const note = (sources: DockerSource[]) =>
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify(sources)), db);
	const known = only ? lastSources(db) : [];
	// unread, the last known list stays rather than claiming there is no Docker at all
	if (read.error === undefined) note(read.docker);
	try {
		emit(`panel db copy: ${await (deps.copyPanel ?? snapshotPanelDb)(db)}`);
	} finally {
		// the copy names only this part; the plan page goes on knowing all the others, a copy that
		// failed included (before: chosen containers looked deleted until the next whole backup)
		if (only) note([...known.filter((s) => !only.docker.has(sourceTag(s))), ...read.docker]);
	}
}

/** What belongs to the saved things and is in no backup; null: it could not be found out. */
const missedBy = (
	db: Db,
	deps: Deps,
	docker: DockerSource[],
	only: BackupScope | undefined,
	emit: (line: string) => void
): Promise<string[] | null> =>
	(deps.gaps ?? readGaps)(db, docker, only?.folders).then(
		(gaps) => gaps.filter(gapWarns).map((g) => g.name),
		(e: unknown) => {
			// it is told, and is no reason to go without a backup
			emit(`what is in no backup could not be looked for: ${errMessage(e)}`);
			return null;
		}
	);

/**
 * Backs up files and every managed database to each repository, one after another, then applies
 * retention there. It runs in the background for as long as it takes; one run at a time. What it is
 * made for (the plan, an update, a restore) decides the rest: backup-purpose.ts.
 */
export function runBackup(
	trigger: BackupRunRow['trigger'],
	deps: Deps & Targets & BackupPurpose = {}
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.run',
		(emit, signal) =>
			besideNoBackup(emit, signal, async () => {
				const repos = chosen(db, deps.repoIds);
				// a database an earlier backup could not stop again
				await endInterruptedStarts({ db, agent: deps.agent });
				const policy = POLICIES[deps.for ?? 'plan'];
				const { includeData } = getPlan(db);
				const only = scopeOfPurpose(deps, includeData);
				const read = await readDocker(
					db,
					deps,
					deps.for === 'update' ? deps.stack : undefined,
					only
				);
				// a setting that cannot be read is no reason to go without a backup: the last copy stays
				const settings = (only ? only.settings !== false : includeData)
					? await copyServerSettings(db, deps.agent, now()).catch((e: unknown) => [
							`not copied: ${errMessage(e)}`
						])
					: [];
				for (const note of settings) emit(`server settings: ${note}`);
				await copyRecords(db, deps, only, read, emit);
				const missed = policy.looksForGaps ? await missedBy(db, deps, read.docker, only, emit) : [];
				const run: Run = {
					db,
					a,
					host: deps.agent,
					now,
					emit,
					signal,
					trigger,
					docker: read.docker,
					only,
					policy,
					missed: missed ?? [],
					unread: { docker: read.error, kinds: read.kinds, gaps: missed === null, settings }
				};
				try {
					await eachRepo(repos, run, 'backup', (repo) => backupTo(repo, run));
				} finally {
					// the run records themselves do not grow without bound
					const pruned = pruneRuns(db);
					if (pruned > 0) emit(`run history: removed ${pruned} old records`);
				}
				return { repos: repos.length };
			}),
		{ exclusive: true, cancellable: true }
	);
}

/** Takes the newest backup of the repository as a restore would: see backup-rehearsal.ts. */
async function rehearsal(
	repo: BackupRepo,
	run: { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void },
	practise = rehearse
): Promise<Rehearsal> {
	const list = await listSnapshots(repo, [], { db: run.db, agent: run.a }, run.signal);
	try {
		return await practise(repo, list, run);
	} finally {
		releaseList(list);
	}
}

/** What to do about what a check found, in the words of the panel and with where to do it. */
export const checkHints = (r: {
	errors: number;
	suggestPrune: boolean;
	suggestRepairIndex: boolean;
}): string[] => [
	...(r.errors ? [m.backup_check_hint_errors({ count: r.errors })] : []),
	...(r.suggestRepairIndex ? [m.backup_check_hint_index()] : []),
	...(r.suggestPrune ? [m.backup_check_hint_prune()] : [])
];

/** Weekly structure check with a rotating read-data subset so every pack is read once in 12 weeks. */
export function runCheck(
	trigger: BackupRunRow['trigger'],
	deps: Deps & Targets & { practise?: typeof rehearse } = {}
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.check',
		async (emit, signal) => {
			const repos = chosen(db, deps.repoIds);
			const week = Math.floor(now().getTime() / (7 * 86_400_000));
			const subset = `${(week % 12) + 1}/12`;
			await eachRepo(repos, { emit, signal }, 'check', async (repo) => {
				const { result } = await recorded(
					{ db, now, signal },
					repo.id,
					'check',
					trigger,
					async () => {
						emit(`restic check --read-data-subset=${subset}`);
						const r = await a.call(
							'restic.check',
							{ repo: repo.spec, readDataSubset: subset },
							{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
						);
						// the check says the packs are whole; the rehearsal, that the newest backup can be
						// put back. A repository that cannot be listed is told by the check itself.
						let undone: string | null = null;
						const practice = r.errors
							? null
							: await rehearsal(repo, { db, a, signal, emit }, deps.practise).catch(
									(e: unknown) => {
										signal.throwIfAborted();
										undone = `rehearsal not done: ${message(e)}`;
										emit(undone);
										return null;
									}
								);
						const bad = practice?.problems ?? [];
						const untried = practice?.untried ?? [];
						return {
							result: { ...r, rehearsal: bad },
							record: {
								status:
									r.errors || bad.length
										? 'failed'
										: r.suggestPrune || r.suggestRepairIndex || undone !== null
											? 'warning'
											: untried.length
												? 'partial'
												: 'ok',
								log: [
									`errors ${r.errors}${r.suggestPrune ? ', prune suggested' : ''}${r.suggestRepairIndex ? ', repair-index suggested' : ''}`,
									...checkHints(r),
									// before: the record of the check said nothing of it
									...(undone !== null ? [undone] : []),
									...untried.map((p) => `rehearsal: ${p}`),
									...(practice?.left ?? []).map((p) => `rehearsal: ${p}`),
									...(practice
										? bad.length
											? bad.map((p) => `rehearsal: ${p}`)
											: [`rehearsal: ${practice.checked.join(', ') || 'nothing to rehearse'}`]
										: [])
								].join('\n'),
								error: r.errors
									? `${r.errors} errors`
									: bad.length
										? `rehearsal: ${bad.join('; ')}`
										: untried.length
											? `rehearsal: ${untried.join('; ')}`
											: null
							}
						};
					}
				);
				return result.errors ? [`${result.errors} errors`] : result.rehearsal;
			});
		},
		{ exclusive: true, cancellable: true }
	);
}

export function installRestic(deps: Deps = {}): Job {
	const a = agentOf(deps);
	return startJob(
		'restic.install',
		async (emit) => {
			const r = await a.call(
				'restic.install',
				{},
				{
					timeoutMs: 600_000,
					onEvent: (e, d) =>
						emit(
							e === 'progress'
								? `download ${(d as { pct: number }).pct}%`
								: String((d as { line?: string }).line ?? '')
						)
				}
			);
			emit(`restic ${r.version} installed`);
			const repo = await ensureDefaultRepo(deps);
			if (repo) emit(`default repository ready: ${describeRepo(repo.spec).target}`);
			return r;
		},
		{ exclusive: true }
	);
}

/** How long the plan may go without a good backup before it is late. */
export function planStaleHours(db: Db = getDb()): number {
	const { cron } = getPlan(db);
	return staleHours(isValidCron(cron) ? hoursBetween(parseCron(cron)) : null);
}

/**
 * The repositories the plan backs up to, with their last good backup (a warning counts: the copy is
 * there). `since`: a new repository, or a plan just turned on, gets its time first.
 */
export function scheduledRepos(db: Db = getDb()): {
	staleHours: number;
	repos: {
		id: string;
		name: string;
		lastGoodAt: string | null;
		since: string;
		/** A later backup saved a part of the plan only. */
		partialAt?: string | null;
	}[];
} {
	if (!getPlan(db).enabled) return { staleHours: STALE_HOURS, repos: [] };
	const planAt =
		db.select({ at: setting.updatedAt }).from(setting).where(eq(setting.key, 'backup_plan')).get()
			?.at ?? '';
	return {
		staleHours: planStaleHours(db),
		repos: listRepos(db)
			.filter((r) => r.scheduled)
			.map((r) => {
				const good = lastGoodAt(r.id, db);
				return {
					id: r.id,
					name: r.name,
					since: r.createdAt > planAt ? r.createdAt : planAt,
					lastGoodAt: good,
					partialAt: lastPartialAt(r.id, good, db)
				};
			})
	};
}

/**
 * When the last good backup to a repository began (a warning counts: the copy is there). A whole
 * backup by its own outcome; a file part only where the history has no whole backup for it (from
 * before they were written down). Audit 2026-12-23: every good file part counted, so the backup of
 * one stack before a store update, or a backup stopped after its files, kept the plan "on time".
 */
export const lastGoodAt = (repoId: string, db: Db = getDb()): string | null =>
	db
		.select({ at: backupRun.startedAt })
		.from(backupRun)
		.where(
			and(
				eq(backupRun.repoId, repoId),
				or(
					eq(backupRun.kind, 'backup'),
					and(eq(backupRun.kind, 'files'), isNull(backupRun.parentId))
				),
				inArray(backupRun.status, ['ok', 'warning'])
			)
		)
		.orderBy(desc(backupRun.id))
		.limit(1)
		.get()?.at ?? null;

/** When the newest backup to a repository that saved only a part of the plan began, if after `since`. */
export const lastPartialAt = (
	repoId: string,
	since: string | null,
	db: Db = getDb()
): string | null => {
	const at =
		db
			.select({ at: backupRun.startedAt })
			.from(backupRun)
			.where(
				and(
					eq(backupRun.repoId, repoId),
					eq(backupRun.kind, 'backup'),
					eq(backupRun.status, 'partial')
				)
			)
			.orderBy(desc(backupRun.id))
			.limit(1)
			.get()?.at ?? null;
	return at !== null && (since === null || at > since) ? at : null;
};

/**
 * A scheduled backup that ends before its run was written down (another one running, the line full,
 * the repository gone) leaves nothing in the list: it is told here. One that got further tells its
 * own end.
 */
async function tellingWhenNotStarted(run: () => Promise<unknown>, db: Db): Promise<unknown> {
	const newest = () =>
		db.select({ id: backupRun.id }).from(backupRun).orderBy(desc(backupRun.id)).limit(1).get()?.id;
	const before = newest();
	try {
		return await run();
	} catch (e) {
		if (newest() === before)
			fire(
				'schedule.failed',
				'backup',
				{
					severity: 'critical',
					title: say('backup_not_started'),
					body: errMessage(e)
				},
				{ db }
			);
		throw e;
	}
}

// ---- schedule ----------------------------------------------------------------------------------
export function registerSchedules(db: Db = getDb()): void {
	const plan = getPlan(db);
	const configured = listRepos(db).some((r) => r.scheduled);
	// the run is written down as done when the job ends, as failed when it fails or cannot start
	// (another backup running, the heavy line full): not when it was handed to the job line
	// a backup cut short is not started again on its own: the admin is told and decides
	schedule(
		'backup',
		plan.enabled && configured ? plan.cron : '',
		() => tellingWhenNotStarted(() => untilDone(() => runBackup('schedule', { db })), db),
		{ rerun: false }
	);
	schedule('backup.check', plan.enabled && configured && plan.checkCron ? plan.checkCron : '', () =>
		untilDone(() => runCheck('schedule', { db }))
	);
}
backupHooks.planned.push(registerSchedules);
