// Backups: a cron plan that backs up the panel data, hosted apps, sites and managed databases to
// every chosen repository (backup-repos.ts), retention per tag group and a weekly check. Runs are
// recorded in `backup_run`. All of it happens in background jobs without a time limit; the agent runs
// restic as a low-priority worker. Under ATC_E2E_FAKE_STATS=1 backup-fake.ts stands in for the agent.
import { agentOf } from '#lib/server/agent/agent-of.js';
import { gapWarns } from '#lib/backups.js';
import { ensureDefaultRepo } from '#lib/server/backup/backup-connect.js';
import { type DockerSource, sourceTag } from '#lib/server/backup/backup-docker.js';
import { readGaps } from '#lib/server/backup/backup-gaps.js';
import { besideNoBackup } from '#lib/server/backup/backup-gate.js';
import {
	chooseSources,
	noteMissing,
	takeDatabase,
	takeFiles,
	takeStopped
} from '#lib/server/backup/backup-parts-run.js';
import { endInterruptedStarts, lastSources } from '#lib/server/backup/backup-pause.js';
import {
	type BackupPurpose,
	type BackupScope,
	POLICIES
} from '#lib/server/backup/backup-purpose.js';
import { type BackupRepo, describeRepo } from '#lib/server/backup/backup-repos.js';
import {
	backupKind,
	backupOutcome,
	chosen,
	closeRun,
	type Deps,
	depsOf,
	eachRepo,
	message,
	openRun,
	partsLog,
	pruneRuns,
	recorded,
	type Run,
	snapshotPanelDb,
	STOPPED,
	type Targets
} from '#lib/server/backup/backup-runs.js';
import { getPlan, markPruned, pruneDue } from '#lib/server/backup/backup-plan.js';
import { listDockerSources } from '#lib/server/backup/docker-sources.js';
import { setStatus } from '#lib/server/backup/backup-sets.js';
import { takeImages, takeSource } from '#lib/server/backup/backup-sources.js';
import type { BackupPlan, BackupRunRow } from '#lib/server/backup/backup-types.js';
import { remoteDiskOf, uploadsLeft } from '#lib/server/backup/backup-uploads.js';
import { backupWriter, type BackupWriter, Unreachable } from '#lib/server/backup/backup-writer.js';
import { partLabel } from '#lib/server/backup/part-labels.js';
import { keepWholeBackups } from '#lib/server/backup/retention-run.js';
import { copyServerSettings } from '#lib/server/backup/server-copy.js';
import { config } from '#lib/server/config.js';
import { encryptSecret } from '#lib/server/crypto.js';
import type { Db } from '#lib/server/db/index.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { type Job, startJob } from '#lib/server/platform/jobs.js';
import { needRoom } from '#lib/server/platform/room.js';
import { setSetting } from '#lib/server/settings.js';
import { errMessage } from '#lib/shared/error-message.js';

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
				// (small, and in the panel's records, which every whole backup takes whatever is switched off)
				const settings = (only ? only.settings !== false : true)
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
				return { repos: repos.length, repoIds: repos.map((r) => r.id) };
			}),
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
