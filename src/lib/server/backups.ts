// Backups: a cron plan that backs up the panel data, hosted apps, sites and managed databases to
// every chosen repository (backup-repos.ts), retention per tag group and a weekly check. Runs are
// recorded in `backup_run`. All of it happens in background jobs without a time limit; the agent runs
// restic as a low-priority worker. Under ATC_E2E_FAKE_STATS=1 backup-fake.ts stands in for the agent.
import { config } from '#lib/server/config.js';
import { needRoom } from '#lib/server/room.js';
import { errMessage } from '#lib/server/error-text.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import { PARTIAL_TAG, LISTED_TAG, stackTag, staleHours, STALE_HOURS } from '#lib/backups.js';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { STACKS_DIR } from '#lib/server/stacks.js';
import { UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import * as m from '#lib/paraglide/messages.js';
import { appDatabases } from '#lib/server/deploy-db.js';
import { backupRun, setting } from '#lib/server/db/schema.js';
import { copyServerSettings } from '#lib/server/server-copy.js';
import { dirname } from 'node:path';
import { encryptSecret } from '#lib/server/crypto.js';
import { eq, and, inArray, desc, isNull, or } from 'drizzle-orm';
import { fire } from '#lib/server/notify/events.js';
import { formatBytes } from '#lib/format.js';
import {
	getPlan,
	liveReleases,
	PANEL_COPY,
	filesSelection,
	sqliteRoots,
	databaseStdin,
	dbTag,
	pruneDue,
	markPruned,
	SQLITE_COPIES,
	listDockerSources,
	agentOf
} from '#lib/server/backup-selection.js';
import { isValidCron, hoursBetween, parseCron } from '#lib/server/cron.js';
import { keepWholeBackups, listSnapshots } from '#lib/server/backup-snapshots.js';
import { releaseList } from '#lib/server/snapshot-list.js';
import { listApps } from '#lib/server/apps.js';
import { log } from '#lib/server/log.js';
import { manifestText, MANIFEST_TAG, manifestFile } from '#lib/backup-manifest.js';
import { openRepo, ensureDefaultRepo } from '#lib/server/backup-connect.js';
import { remoteDiskOf, uploadsLeft } from '#lib/server/backup-uploads.js';
import { rehearse, type Rehearsal } from '#lib/server/backup-rehearsal.js';
import { forgetStarted, noteStarted, pauseTargets, pause } from '#lib/server/backup-pause.js';
import { recordSet, setStatus } from '#lib/server/backup-sets.js';
import { say } from '#lib/server/notify/text.js';
import { schedule } from '#lib/server/scheduler.js';
import { type BackupRepo, getRepo, listRepos, describeRepo } from '#lib/server/backup-repos.js';
import { type DatabaseRow, listDatabases, answers } from '#lib/server/databases.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { type DockerSource, sourceTag, dumpStdin, serviceTag } from '#lib/server/backup-docker.js';
import { type Job, startJob, untilDone } from '#lib/server/jobs.js';
import {
	type Run,
	type BackupPart,
	openRun,
	backupKind,
	backupOutcome,
	message,
	recorded,
	progressLines,
	INCONSISTENT_TAG,
	closeRun,
	STOPPED,
	partsLog,
	WARM_TAG,
	inTurn,
	type Deps,
	depsOf,
	chosen,
	snapshotPanelDb,
	pruneRuns
} from '#lib/server/backup-runs.js';
import { type SettingValue, setSetting } from '#lib/server/settings.js';
export * from '#lib/server/backup-selection.js';
export * from '#lib/server/backup-runs.js';
export * from '#lib/server/backup-connect.js';
export * from '#lib/server/backup-snapshots.js';

export type BackupPlan = SettingValue<'backup_plan'>;
export type BackupRunRow = typeof backupRun.$inferSelect;
export type { AgentLike };

/**
 * Files, databases and retention of one repository, written down as one `backup` record with the
 * outcome (success, partial, failed) beside the record of every part. Returns what failed.
 */
async function backupTo(repo: BackupRepo, run: Run): Promise<string[]> {
	const { db, a, emit, signal, trigger } = run;
	const plan = getPlan(db);
	const unlimited = { timeoutMs: UNLIMITED_MS, signal };
	const parts: BackupPart[] = [];
	const summary = openRun(db, repo.id, backupKind(run.stack), trigger, run.now());
	// Before anything is paused or copied: a backup must not take the server's last space. With the
	// run written down, so that the repository has its failed backup in the list and its notice
	// (audit 2026-12-23: it failed before that, and the backup to another repository hid it).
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
	let setFiles: string | null = null;
	const failedLabels = () => parts.filter((p) => p.status === 'failed').map((p) => p.label);
	/**
	 * Written down as the backup goes, as one that did not end: when it is stopped, or the panel
	 * ends, its parts are known for what they are, and retention lets them go once a later backup
	 * is there. Audit 2026-12-23: they were written down at the very end only; a backup cut before
	 * that looked like one whose list was lost, which is kept for ever, with every snapshot near it.
	 */
	const noteSet = () => {
		const rows = db
			.select({ kind: backupRun.kind, snapshotId: backupRun.snapshotId })
			.from(backupRun)
			.where(eq(backupRun.parentId, summary.id))
			.all();
		const files = rows.find((r) => r.kind === 'files' && r.snapshotId)?.snapshotId;
		if (!files) return;
		setFiles = files;
		recordSet(
			repo.id,
			files,
			rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
			'failed',
			db
		);
	};
	/**
	 * Which snapshots make this backup, as a snapshot in the repository: a server without this
	 * panel's records (a move, a lost panel) still puts the right parts together. Tried twice; a
	 * backup without it is not whole (its parts could be put together wrongly elsewhere), so the
	 * retention that would push older backups out does not run.
	 */
	const writeManifest = async () => {
		const rows = db
			.select({ kind: backupRun.kind, snapshotId: backupRun.snapshotId })
			.from(backupRun)
			.where(eq(backupRun.parentId, summary.id))
			.all();
		const files = rows.find((r) => r.kind === 'files' && r.snapshotId)?.snapshotId;
		const startedAt = run.now().toISOString();
		const failed = () =>
			parts.push({
				label: 'list of parts',
				status: 'failed',
				startedAt,
				finishedAt: run.now().toISOString()
			});
		// review: without a file snapshot nothing names the backup: it is not whole
		if (!files) {
			emit('list of parts not written: no file snapshot');
			return void failed();
		}
		// kept apart from the run history: clearing it does not break the backup into pieces
		setFiles = files;
		recordSet(
			repo.id,
			files,
			rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
			null,
			db
		);
		// what a restore can read back: one it could not is not written
		let text: string;
		try {
			text = manifestText(
				files,
				rows.flatMap((r) => (r.kind !== 'files' && r.snapshotId ? [r.snapshotId] : [])),
				backupOutcome(parts)
			);
		} catch (e) {
			emit(`list of parts not written: ${message(e)}`);
			return void failed();
		}
		for (let i = 0; i < 2; i++) {
			signal.throwIfAborted();
			try {
				const r = await a.call(
					'restic.backup',
					{
						repo: getRepo(repo.id, db)?.spec ?? repo.spec,
						paths: [],
						exclude: [],
						tags: [MANIFEST_TAG],
						stdinText: text,
						stdinFilename: manifestFile(files)
					},
					unlimited
				);
				// no snapshot, or one restic warned about: not a list a restore can count on
				if (!r.snapshotId) throw new Error('restic made no snapshot');
				if (r.warnings.length) throw new Error(r.warnings.join('; '));
				return void emit(`list of parts: snapshot ${r.snapshotId.slice(0, 8)}`);
			} catch (e) {
				emit(`list of parts not written: ${message(e)}`);
			}
		}
		signal.throwIfAborted();
		failed();
	};
	const attempt = async (
		kind: string,
		label: string,
		params: Pick<OpParams<'restic.backup'>, 'paths' | 'exclude' | 'tags'> &
			Partial<OpParams<'restic.backup'>>,
		{
			files = false,
			inconsistent = false,
			notes = []
		}: { files?: boolean; inconsistent?: boolean; notes?: readonly string[] } = {}
	): Promise<boolean> => {
		const startedAt = run.now().toISOString();
		try {
			const part = { ...run, parentId: summary.id };
			const { status } = await recorded(part, repo.id, kind, trigger, async () => {
				// also finds out at once that the disk or server is away, before anything is read
				if (files) await openRepo(repo, { db, agent: a }, signal);
				emit(`${label}: ${params.paths.join(' ') || 'dump'}`);
				const r = await a.call(
					'restic.backup',
					{
						repo: getRepo(repo.id, db)?.spec ?? repo.spec,
						stdinCommand: undefined,
						stdinEnv: undefined,
						stdinFilename: undefined,
						host: undefined,
						...params
					},
					{ ...unlimited, onEvent: progressLines(emit) }
				);
				// review: restic answered without a snapshot; such a part saved nothing a restore can take
				if (!r.snapshotId) throw new Error('restic made no snapshot');
				const warnings = [...notes, ...r.warnings];
				for (const w of warnings.slice(0, 20)) emit(`  warning: ${w}`);
				emit(
					`${label}: snapshot ${r.snapshotId?.slice(0, 8) ?? '-'} (${r.totalFilesProcessed} files, ${formatBytes(r.totalBytesProcessed)}, ${formatBytes(r.dataAdded)} new)`
				);
				if (inconsistent) emit(`${label}: copy of live database files; it may not be consistent`);
				return {
					result: r,
					record: {
						status: warnings.length || inconsistent ? 'warning' : 'ok',
						snapshotId: r.snapshotId,
						bytes: r.totalBytesProcessed,
						files: params.stdinCommand ? 1 : r.totalFilesProcessed,
						log: [
							...(inconsistent
								? ['copy of live database files (no dump): it may not be consistent']
								: []),
							`new ${r.filesNew}, changed ${r.filesChanged}, unchanged ${r.filesUnmodified}, added ${r.dataAdded} bytes`,
							...warnings.slice(0, 5)
						].join('\n')
					}
				};
			});
			parts.push({
				label,
				status: status === 'warning' ? 'warning' : 'ok',
				startedAt,
				finishedAt: run.now().toISOString(),
				...(inconsistent ? { inconsistent } : {})
			});
			noteSet();
			return true;
		} catch (e) {
			emit(`${label} failed: ${message(e)}`);
			parts.push({ label, status: 'failed', startedAt, finishedAt: run.now().toISOString() });
			signal.throwIfAborted();
			// nothing else can be written to a repository that does not open
			if (files && !(await reachable(repo, run))) throw new Unreachable(failedLabels());
			return false;
		}
	};

	try {
		const partial = run.stack ? [PARTIAL_TAG] : [];
		const live = liveReleases(db);
		const apps = run.stack || !plan.includeApps ? [] : listApps(db);
		const held = pauseTargets(plan.pause, apps, run.docker);
		const holds = held.apps.length + held.docker.length > 0;
		// folders with a database that is dumped: a copy of the live files would only mislead
		const folders = run.docker.flatMap((s) => s.databases.flatMap((d) => d.folders ?? []));
		// one stack: the panel's records and keys (a restore reads them) and the stack's own folder
		const selection = run.stack
			? {
					paths: ['/etc/atc-server', dirname(PANEL_COPY()), `${STACKS_DIR()}/${run.stack}`],
					exclude: [...SENSITIVE_PATHS]
				}
			: filesSelection(plan, listRepos(db), live);
		const sqlite = run.stack
			? { roots: [`${STACKS_DIR()}/${run.stack}`], exclude: [], keep: [] }
			: sqliteRoots(plan, live);
		const exclude = [...selection.exclude, ...folders.map((f) => `${f}/*`)];
		const takeFiles = () =>
			withSqlite(run, { ...sqlite, exclude: [...sqlite.exclude, ...folders] }, (copies, notes) =>
				attempt(
					'files',
					'files',
					{
						paths: [...new Set([...selection.paths, ...copies])],
						exclude,
						// review: the stack named, or the backups of two stacks made one series in retention
						tags: ['files', LISTED_TAG, ...partial, ...(run.stack ? [stackTag(run.stack)] : [])]
					},
					{ files: true, notes }
				)
			);
		const takeDatabase = (row: DatabaseRow) => {
			const s = databaseStdin(row);
			return whileRunning(
				run,
				row,
				() =>
					attempt(dbTag(row.id), `db ${row.name}`, {
						paths: [],
						exclude: [],
						tags: ['db', dbTag(row.id)],
						stdinCommand: s.command,
						stdinEnv: s.env,
						stdinFilename: s.filename
					}),
				() => {
					const at = run.now().toISOString();
					parts.push({
						label: `db ${row.name}: left running, not stopped again`,
						status: 'warning',
						startedAt: at,
						finishedAt: at
					});
				}
			);
		};
		/** `ranAgain`: stopped for the copy, but the time limit started it again before it was read. */
		const takeSource = async (source: DockerSource, stopped: boolean, ranAgain = false) => {
			const tag = sourceTag(source);
			const dumped = new Set<string>();
			const undumped = new Set<string>();
			for (const d of source.databases) {
				const s = dumpStdin(d);
				const ok = await attempt(tag, `docker ${source.name}/${d.service}`, {
					paths: [],
					exclude: [],
					tags: ['docker', tag, serviceTag(d.service), ...partial],
					stdinCommand: s.command,
					stdinFilename: s.filename
				});
				for (const v of d.volumes) (ok ? dumped : undumped).add(v);
				if (!ok) for (const f of d.folders ?? []) undumped.add(f);
			}
			// a database that gave no dump is copied as it is: kept, but its dump still counts as
			// failed and the copy is marked as possibly inconsistent
			const volumes = source.volumes.filter((v) => !dumped.has(v.name));
			const paths = [
				...volumes.map((v) => v.path),
				...source.databases.flatMap((d) => d.folders ?? []).filter((f) => undumped.has(f))
			];
			if (paths.length === 0) return;
			const unsafe = ranAgain || (!stopped && (source.live ?? []).length > 0);
			if (ranAgain) emit(`docker ${source.name}: copied while it runs again (time limit)`);
			else if (unsafe) emit(`docker ${source.name}: no dump for ${source.live!.join(', ')}`);
			// A volume whose data Docker mounts from elsewhere is an empty folder while none of its
			// containers runs: mounted for the copy, or its part counts as failed (audit 2026-12-23:
			// the empty folder was saved and the backup counted as whole).
			const mounted: string[] = [];
			for (const v of volumes.filter((x) => x.outside))
				try {
					const r = await a.call('docker.volume.hold', { name: v.name }, { timeoutMs: 180_000 });
					if (r.held) {
						mounted.push(v.name);
						emit(`docker ${source.name}: volume ${v.name} mounted for the copy`);
					}
				} catch (e) {
					emit(`docker ${source.name}: volume ${v.name} could not be mounted: ${message(e)}`);
					const at = run.now().toISOString();
					parts.push({
						label: `docker ${source.name}: volume ${v.name}`,
						status: 'failed',
						startedAt: at,
						finishedAt: at
					});
				}
			try {
				await withSqlite(run, { roots: paths, exclude: [], keep: [] }, (copies, notes) =>
					attempt(
						tag,
						`docker ${source.name}`,
						{
							paths: [...paths, ...copies],
							exclude: [],
							tags: [
								'docker',
								tag,
								...(undumped.size > 0 || unsafe ? [INCONSISTENT_TAG] : []),
								...partial
							]
						},
						{ inconsistent: undumped.size > 0 || unsafe, notes }
					)
				);
			} finally {
				for (const name of mounted)
					await a
						.call('docker.volume.hold', { name, release: true }, { timeoutMs: 180_000 })
						.catch((e: unknown) => {
							log.warn({ err: e, name }, 'backup: a volume mounted for the copy stays mounted');
							emit(`docker ${source.name}: volume ${name} stays mounted: ${message(e)}`);
						});
			}
		};

		const databases = plan.includeDatabases && !run.stack ? listDatabases(db) : [];
		const own = new Set(held.apps.flatMap((row) => appDatabases(row, db).map((d) => d.id)));
		if (holds) {
			// everything is read once while the apps run; what is left for the stop is what changed since
			const warm = await warmCopy(repo, run, {
				paths: [
					...selection.paths,
					...held.docker.flatMap((s) => {
						const dumped = new Set(s.databases.flatMap((d) => d.volumes));
						return s.volumes.filter((v) => !dumped.has(v.name)).map((v) => v.path);
					})
				],
				exclude
			});
			const stop = await pause(held, { db, agent: run.host, emit, now: run.now });
			try {
				await takeFiles();
				for (const row of databases.filter((d) => own.has(d.id))) await takeDatabase(row);
				// after the time limit the services run again: their copies are taken live
				for (const source of held.docker) await takeSource(source, true, stop.cut());
			} finally {
				const { seconds, cut, failed } = await stop.end();
				// the admin has to hear of it: the backup does not count as a good one
				const at = run.now().toISOString();
				for (const name of failed)
					parts.push({ label: `start ${name}`, status: 'failed', startedAt: at, finishedAt: at });
				downtime = `chosen apps stopped for ${seconds} s${cut ? ' (time limit: started before the copy was done)' : ''}`;
				// the apps ran again while they were copied: not a whole backup, retention keeps the last one
				if (cut)
					parts.push({ label: 'stopped apps', status: 'failed', startedAt: at, finishedAt: at });
			}
			if (warm) await forgetWarm(repo, run, warm);
		} else await takeFiles();
		for (const row of databases) if (!holds || !own.has(row.id)) await takeDatabase(row);
		// the server's own settings: a part that was not read is in this backup as it was before
		if (run.unreadSettings?.length) {
			const at = run.now().toISOString();
			parts.push({
				label: `server settings (${run.unreadSettings.length} not read now)`,
				status: 'warning',
				startedAt: at,
				finishedAt: at
			});
		}
		// Docker could not be read: that part is missing, not skipped
		if (run.dockerError !== undefined) {
			const at = run.now().toISOString();
			emit(`docker failed: ${run.dockerError}`);
			parts.push({ label: 'docker', status: 'failed', startedAt: at, finishedAt: at });
		}
		for (const source of run.docker)
			if (!held.docker.includes(source)) await takeSource(source, false);
		await writeManifest();
		// On a remote disk the backup is there only when the disk has taken all of it: until then
		// it lies in the cache of the mount, on this server.
		const disk = remoteDiskOf(repo.spec, run.db);
		const waiting =
			disk !== null && backupOutcome(parts) !== 'failed'
				? await uploadsLeft(disk, { a, signal, emit })
				: 0;
		if (waiting > 0) {
			const at = run.now().toISOString();
			emit(`${waiting} files are not on the remote disk yet: the backup is not whole there`);
			parts.push({
				label: `upload to the remote disk (${waiting} files still wait on this server)`,
				status: 'warning',
				startedAt: at,
				finishedAt: at
			});
		}
		// Retention runs after every backup that got this far. One with warnings or with a part
		// missing counts as such: the policy keeps the whole ones among themselves as well
		// (keptBackups), so a worse backup never pushes the last whole one out of the window. It
		// used to be skipped after anything but a whole backup: where every night has a warning,
		// nothing was ever let go.
		const outcome = backupOutcome(parts);
		// what this backup is, before it is weighed against the others
		if (setFiles) setStatus(repo.id, setFiles, outcome, db);
		if (outcome === 'failed') {
			// nothing was added: there is nothing to make room for
			retention = 'retention skipped: nothing was saved, older snapshots are all kept';
			emit(retention);
		} else if (waiting > 0) {
			// the new backup is not there yet: the older ones are what the remote disk has
			retention = 'retention skipped: the remote disk has not received the backup yet';
			emit(retention);
		} else {
			const prune = pruneDue(run.db, repo.id, run.now());
			emit(prune ? 'apply retention and prune' : 'apply retention');
			retention = await recorded(run, repo.id, 'forget', trigger, async () => {
				const r = await keepWholeBackups(repo, plan.policy, prune, {
					db: run.db,
					a,
					signal,
					emit
				});
				// nothing let go, nothing pruned: the week's prune is still due
				if (r.pruned) markPruned(run.db, repo.id, run.now());
				emit(`retention: kept ${r.kept}, removed ${r.removed}`);
				return { result: r, record: { log: `kept ${r.kept}, removed ${r.removed}` } };
			}).then(
				({ result: r }) => `retention: kept ${r.kept}, removed ${r.removed}`,
				(e: unknown) => {
					emit(`retention failed: ${message(e)}`);
					return `retention failed: ${message(e)}`;
				}
			);
			signal.throwIfAborted();
		}
	} catch (e) {
		broken = e instanceof Unreachable ? null : message(e);
		throw e;
	} finally {
		// something outside the parts broke: what is left of them does not make a whole backup
		const whole = backupOutcome(parts);
		const outcome = broken !== null && (whole === 'ok' || whole === 'warning') ? 'failed' : whole;
		const failed = [...failedLabels(), ...(broken !== null ? [broken] : [])];
		const status = signal.aborted ? 'failed' : outcome;
		if (setFiles) setStatus(repo.id, setFiles, status, db);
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
	return failedLabels();
}
/**
 * Runs `work` with whole copies of the SQLite files in use under `where` beside them; `notes` names
 * the ones that could not be copied. The copies take room only while they are read.
 */
async function withSqlite<T>(
	{ a, signal, emit }: Run,
	where: Pick<OpParams<'sqlite.copies'>, 'roots' | 'exclude' | 'keep'>,
	work: (copies: string[], notes: string[]) => Promise<T>
): Promise<T> {
	if (where.roots.length === 0) return work([], []);
	const target = SQLITE_COPIES();
	const r = await a
		.call('sqlite.copies', { ...where, target }, { timeoutMs: UNLIMITED_MS, signal })
		.catch((e: unknown) => {
			signal.throwIfAborted();
			return { files: [{ path: where.roots.join(' '), bytes: 0, error: message(e) }] };
		});
	const good = r.files.filter((f) => f.error === undefined);
	if (good.length > 0)
		emit(
			`${good.length} SQLite files copied whole (${formatBytes(good.reduce((n, f) => n + f.bytes, 0))})`
		);
	try {
		return await work(
			good.length > 0 ? [target] : [],
			r.files.filter((f) => f.error !== undefined).map((f) => `SQLite ${f.path}: ${f.error}`)
		);
	} finally {
		if (good.length > 0)
			await a
				.call('fs.delete', { paths: [target], recursive: true }, { timeoutMs: UNLIMITED_MS })
				.catch((e: unknown) => log.warn({ err: e }, 'backup: SQLite copies not removed'));
	}
}

/**
 * A database the user keeps stopped runs for as long as its dump takes. `leftRunning`: it could not
 * be stopped again; the backup says so in its outcome (review: only its log did).
 */
async function whileRunning<T>(
	{ a, emit, db }: Run,
	row: DatabaseRow,
	work: () => Promise<T>,
	leftRunning: (error: string) => void
) {
	const id = row.containerName;
	const state = await a.call('docker.container.inspect', { id }, { timeoutMs: 20_000 }).then(
		(c) => c.state,
		() => null
	);
	if (state !== 'exited' && state !== 'created') return work();
	const act = (action: 'start' | 'stop') =>
		a.call('docker.container.action', { id, action, timeoutSec: 60 }, { timeoutMs: 120_000 });
	emit(`db ${row.name}: is stopped; started for the dump`);
	// on disk before it runs: a panel that ends during the dump stops it when it is back
	await noteStarted(id, db);
	try {
		await act('start');
		await answers(row, a);
		return await work();
	} finally {
		await act('stop').catch((e: unknown) => {
			emit(`db ${row.name}: not stopped again: ${message(e)}`);
			leftRunning(message(e));
		});
		forgetStarted(id, db);
	}
}

/** The first pass of a backup with a stop; without it the stop is longer, nothing else. */
async function warmCopy(
	repo: BackupRepo,
	run: Run,
	{ paths, exclude }: { paths: string[]; exclude: string[] }
): Promise<string | null> {
	const { a, db, emit, signal } = run;
	try {
		await openRepo(repo, { db, agent: a }, signal);
		emit('first pass, before anything is stopped');
		const r = await a.call(
			'restic.backup',
			{ repo: getRepo(repo.id, db)?.spec ?? repo.spec, paths, exclude, tags: [WARM_TAG] },
			{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
		);
		return r.snapshotId;
	} catch (e) {
		signal.throwIfAborted();
		emit(`first pass failed: ${message(e)}`);
		return null;
	}
}
const forgetWarm = (repo: BackupRepo, { a, db, emit, signal }: Run, id: string) =>
	a
		.call(
			'restic.forget-snapshots',
			{ repo: getRepo(repo.id, db)?.spec ?? repo.spec, snapshots: [id], prune: false },
			{ timeoutMs: UNLIMITED_MS, signal }
		)
		.catch((e: unknown) => emit(`first pass not removed: ${message(e)}`));

class Unreachable extends Error {
	constructor(readonly failed: string[]) {
		super(failed.join(', '));
	}
}
const reachable = (repo: BackupRepo, { db, a, signal }: Run): Promise<boolean> =>
	openRepo(repo, { db, agent: a }, signal).then(
		() => true,
		() => false
	);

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
	/** Only this Docker stack, with the panel's records (whatever the plan includes). */
	stack?: string;
};

/**
 * Backs up files and every managed database to each repository, one after another, then applies
 * retention there. It runs in the background for as long as it takes; one run at a time.
 */
export function runBackup(trigger: BackupRunRow['trigger'], deps: Deps & Targets = {}): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.run',
		async (emit, signal) => {
			const repos = chosen(db, deps.repoIds);
			const { includeData, includeDocker } = getPlan(db);
			const { stack } = deps;
			let dockerError: string | undefined;
			const all =
				includeDocker || stack
					? await (deps.docker ?? listDockerSources)(db, stack).catch((e: unknown) => {
							// not skipped in silence: the Docker part counts as failed
							dockerError = message(e);
							return [];
						})
					: [];
			if (stack && dockerError !== undefined)
				throw new Error(`docker could not be read: ${dockerError}`);
			const docker = stack ? all.filter((s) => s.kind === 'stack' && s.name === stack) : all;
			if (stack && docker.length === 0) throw new Error(`stack ${stack} not found`);
			// travels in the copy of the panel database: a restore has to know what belongs together.
			// Unread, the last known list stays rather than claiming there is no Docker at all
			if (dockerError === undefined)
				setSetting('docker_sources_enc', encryptSecret(JSON.stringify(docker)), db);
			// a setting that cannot be read is no reason to go without a backup: the last copy stays
			const unreadSettings = includeData
				? await copyServerSettings(db, deps.agent, now()).catch((e: unknown) => [
						`not copied: ${errMessage(e)}`
					])
				: [];
			for (const note of unreadSettings) emit(`server settings: ${note}`);
			if (includeData || stack)
				emit(`panel db copy: ${await (deps.copyPanel ?? snapshotPanelDb)(db)}`);
			const run: Run = {
				db,
				a,
				host: deps.agent,
				now,
				emit,
				signal,
				trigger,
				docker,
				stack,
				dockerError,
				unreadSettings
			};
			try {
				await eachRepo(repos, run, 'backup', (repo) => backupTo(repo, run));
			} finally {
				// the run records themselves do not grow without bound
				const pruned = pruneRuns(db);
				if (pruned > 0) emit(`run history: removed ${pruned} old records`);
			}
			return { repos: repos.length };
		},
		{ exclusive: true, cancellable: true }
	);
}

/** Takes the newest backup of the repository as a restore would: see backup-rehearsal.ts. */
async function rehearsal(
	repo: BackupRepo,
	run: { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void }
): Promise<Rehearsal> {
	const list = await listSnapshots(repo, [], { db: run.db, agent: run.a }, run.signal);
	try {
		return await rehearse(repo, list, { ...run, includesData: getPlan(run.db).includeData });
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
export function runCheck(trigger: BackupRunRow['trigger'], deps: Deps & Targets = {}): Job {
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
						const practice = r.errors
							? null
							: await rehearsal(repo, { db, a, signal, emit }).catch((e: unknown) => {
									signal.throwIfAborted();
									emit(`rehearsal not done: ${message(e)}`);
									return null;
								});
						const bad = practice?.problems ?? [];
						return {
							result: { ...r, rehearsal: bad },
							record: {
								status:
									r.errors || bad.length
										? 'failed'
										: r.suggestPrune || r.suggestRepairIndex
											? 'warning'
											: 'ok',
								log: [
									`errors ${r.errors}${r.suggestPrune ? ', prune suggested' : ''}${r.suggestRepairIndex ? ', repair-index suggested' : ''}`,
									...checkHints(r),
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
					body: e instanceof Error ? e.message : String(e)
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
