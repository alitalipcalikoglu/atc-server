// Backups: a cron plan that backs up the panel data, hosted apps, sites and managed databases to
// every chosen repository (backup-repos.ts), retention per tag group and a weekly check. Runs are
// recorded in `backup_run`. All of it happens in background jobs without a time limit; the agent runs
// restic as a low-priority worker. Under ATC_E2E_FAKE_STATS=1 backup-fake.ts stands in for the agent.
import { z } from 'zod';
import { SENSITIVE_PATHS } from '#lib/shared/sensitive-paths.js';
import { MANIFEST_TAG, manifestFile, manifestText } from '#lib/backup-manifest.js';
import {
	filesOfSetParts,
	forgetSetParts,
	partsOfSet,
	recordSet,
	getSetStatus,
	reconcileSets,
	setsOfRepo,
	setStatus,
	type SetStatus
} from '#lib/server/backup-sets.js';
import { and, desc, eq, inArray, isNull, like, ne, notInArray, or } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { fakeAgent } from '#lib/server/backup-fake.js';
import {
	addRepo,
	deleteRepo,
	describeRepo,
	getRepo,
	hasRepo,
	isDefaultRepo,
	listRepos,
	repoExcludes,
	updateRepo,
	type BackupRepo
} from '#lib/server/backup-repos.js';
import {
	answers,
	deleteDump,
	listDatabases,
	dumpCommand,
	secretsOf,
	DUMPS_DIR,
	type DatabaseRow,
	type DumpRow
} from '#lib/server/databases.js';
import {
	LISTED_TAG,
	PARTIAL_TAG,
	stackTag,
	STALE_HOURS,
	staleHours,
	type RunError
} from '#lib/backups.js';
import { formatBytes } from '#lib/format.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { backupRun, dbDump, setting } from '#lib/server/db/schema.js';
import { startJob, untilDone, type Job } from '#lib/server/jobs.js';
import { log } from '#lib/server/log.js';
import { hoursBetween, isValidCron, parseCron } from '#lib/server/cron.js';
import { fire } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { getMaintenance } from '#lib/server/maintenance-settings.js';
import { schedule } from '#lib/server/scheduler.js';
import { getSetting, setSetting, settingSchemas, type SettingValue } from '#lib/server/settings.js';
import { onDisk } from '#lib/server/db/durable.js';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { hostname } from 'node:os';
import { manifestOf, retentionForget, seriesOf, type SetOf } from '#lib/server/backup-retention.js';
import { PartsLost, partsOfBackup, sameBackup } from '#lib/server/restore-item.js';
import * as m from '#lib/paraglide/messages.js';
import { listApps } from '#lib/server/apps.js';
import { errMessage } from '#lib/server/action-kit.js';
import { copyServerSettings } from '#lib/server/server-copy.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import { pause, pauseTargets } from '#lib/server/backup-pause.js';
import { appDatabases } from '#lib/server/deploy-db.js';
import { listSites, SITES_DIR } from '#lib/server/sites.js';
import { currentSiteRelease } from '#lib/server/site-deploy.js';
import { inspectContainer, listContainers, listVolumes } from '#lib/server/docker.js';
import { listStacks, STACKS_DIR } from '#lib/server/stacks.js';
import {
	dockerSources,
	dumpStdin,
	serviceTag,
	sourceTag,
	type DockerSource
} from '#lib/server/backup-docker.js';
import {
	DEFAULT_REPO_PATH,
	resticSnapshot,
	type OpParams,
	type ResticPolicy,
	type ResticRepo,
	type ResticSnapshot
} from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

export type BackupPlan = SettingValue<'backup_plan'>;
export type BackupRunRow = typeof backupRun.$inferSelect;
import type { AgentLike } from '#lib/server/agent/client.js';
export type { AgentLike };

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
export const DEFAULT_PLAN: BackupPlan = settingSchemas.backup_plan.parse({});
/** Where whole copies of SQLite files in use lie while a backup reads them, at their own paths. */
export const SQLITE_COPIES = () => `${config.DATA_DIR}/backup/sqlite`;
export const PANEL_COPY = () => `${config.DATA_DIR}/backup/panel.db`;
/** Infixes of the folders a restore in place works with (restore-item.ts). */
export const RESTORING = '.restoring-';
export const SET_ASIDE = '.before-';
export const RESTORE_DIR = () => `${config.DATA_DIR}/restores`;
/** Hooks other modules (notifications) attach to. */
export const backupHooks: { finished: ((run: BackupRunRow) => void)[] } = { finished: [] };

export const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? (fake() ? fakeAgent : agent);

// ---- settings ----------------------------------------------------------------------------------
/** Forgets the connection; what is stored in the repository stays there. */
export function removeRepo(id: string, db: Db = getDb()): void {
	const repo = getRepo(id, db);
	if (repo && isDefaultRepo(repo.spec)) throw new Error(m.backup_error_default_repo());
	deleteRepo(id, db);
	registerSchedules(db);
}
export function scheduleRepo(id: string, scheduled: boolean, db: Db = getDb()): void {
	updateRepo(id, { scheduled }, db);
	registerSchedules(db);
}
/** The plan nobody saved yet: at the time answered during the installation, when it is one. */
export const firstPlan = (asked: string | undefined): BackupPlan =>
	asked && isValidCron(asked) ? { ...DEFAULT_PLAN, cron: asked.trim() } : DEFAULT_PLAN;
export function getPlan(db: Db = getDb()): BackupPlan {
	return getSetting('backup_plan', db) ?? firstPlan(config.BACKUP_CRON);
}
export function setPlan(plan: BackupPlan, db: Db = getDb()): void {
	setSetting('backup_plan', plan, db);
	registerSchedules(db);
}

// ---- what gets backed up -----------------------------------------------------------------------
export function filesSelection(
	plan: BackupPlan,
	repos: readonly BackupRepo[] = [],
	/** Directories of the releases that are live. */
	live: readonly string[] = []
): { paths: string[]; exclude: string[] } {
	const paths = ['/etc/atc-server', '/etc/caddy'];
	if (plan.includeData) paths.push(config.DATA_DIR);
	if (plan.includeApps) paths.push(APPS_DIR);
	if (plan.includeSites) paths.push(SITES_DIR);
	paths.push(...plan.extraPaths);
	const exclude = [
		// the live SQLite file is replaced by the consistent copy under DATA_DIR/backup
		`${config.DATA_DIR}/panel.db`,
		`${config.DATA_DIR}/panel.db-*`,
		`${config.DATA_DIR}/dumps`,
		`${config.DATA_DIR}/restores`,
		`${config.DATA_DIR}/restore-view`,
		// secrets in the clear the panel keeps encrypted and writes again (registry logins)
		...SENSITIVE_PATHS,
		// a restore in place is running: what it set aside is not part of the server
		...[APPS_DIR, SITES_DIR, `${config.DATA_DIR}/stacks`].flatMap((dir) => [
			`${dir}/*${RESTORING}*`,
			`${dir}/*${SET_ASIDE}*`
		]),
		// of the releases only the live ones; a `!` pattern takes back what an earlier one left out
		`${APPS_DIR}/*/releases/*`,
		`${SITES_DIR}/*/releases/*`,
		...live.map((dir) => `!${dir}`),
		// after the live releases, or their modules would come along: the last match counts
		'**/node_modules',
		'**/.cache',
		'**/.npm',
		...repoExcludes(repos),
		...plan.exclude
	];
	return { paths: [...new Set(paths)], exclude };
}

/** Where the apps, sites and stacks of the file part may keep SQLite files. */
export function sqliteRoots(
	plan: BackupPlan,
	live: readonly string[]
): Pick<OpParams<'sqlite.copies'>, 'roots' | 'exclude' | 'keep'> {
	const roots = [
		...(plan.includeData ? [STACKS_DIR()] : []),
		...(plan.includeApps ? [APPS_DIR] : []),
		...(plan.includeSites ? [SITES_DIR] : []),
		...plan.extraPaths
	];
	// `<root>/<id>/releases/<release>`: of each place only the release that is live
	const releases = [...new Set(live.map((dir) => dirname(dir)))];
	return {
		roots: [...new Set(roots)],
		exclude: [...releases, ...plan.exclude.filter((p) => /^\/[^*?[\]{}]+$/.test(p))],
		keep: [...live]
	};
}

/** The live release of every app and static site. */
export function liveReleases(db: Db = getDb()): string[] {
	return [
		...listApps(db).map((a) => a.currentRelease),
		...listSites(db).map((s) => (s.kind === 'static' ? currentSiteRelease(s.id, db) : null))
	].filter((dir) => dir !== null);
}

/** Containers inspected at once while the sources are read. */
const INSPECT_PARALLEL = 4;

/**
 * The stacks and containers of the panel that hold data; none without a running Docker. With
 * `only`, just that stack and its containers are inspected (a backup before a store update).
 */
export async function listDockerSources(db: Db = getDb(), only?: string): Promise<DockerSource[]> {
	const stacks = listStacks(db).filter((s) => only === undefined || s.name === only);
	const containers = (await listContainers(true)).filter((c) =>
		only === undefined
			? stacks.some((s) => s.name === c.composeProject) || c.labels['atc.kind'] === 'container'
			: c.composeProject === only
	);
	if (stacks.length === 0 && containers.length === 0) return [];
	const details: (readonly [string, Awaited<ReturnType<typeof inspectContainer>>])[] = [];
	for (let i = 0; i < containers.length; i += INSPECT_PARALLEL)
		details.push(
			...(await Promise.all(
				containers
					.slice(i, i + INSPECT_PARALLEL)
					.map(async (c) => [c.name, await inspectContainer(c.id)] as const)
			))
		);
	return dockerSources(stacks, containers, await listVolumes(), new Map(details));
}

/** Pruning a repository rewrites its packs: once a week is enough, `forget` runs every time. */
export const PRUNE_EVERY_MS = 7 * 86_400_000;
export function pruneDue(db: Db, repoId: string, now: Date): boolean {
	const last = getSetting('restic_pruned_at', db)?.[repoId];
	return !last || now.getTime() - Date.parse(last) >= PRUNE_EVERY_MS;
}
function markPruned(db: Db, repoId: string, now: Date): void {
	setSetting(
		'restic_pruned_at',
		{ ...getSetting('restic_pruned_at', db), [repoId]: now.toISOString() },
		db
	);
}

/** The restic stdin command for a managed database dump through `docker exec`. */
export function databaseStdin(row: DatabaseRow): {
	command: string[];
	env: Record<string, string>;
	filename: string;
} {
	const d = dumpCommand(row, secretsOf(row));
	const env: Record<string, string> = {};
	for (const kv of d.env) {
		const i = kv.indexOf('=');
		env[kv.slice(0, i)] = kv.slice(i + 1);
	}
	return {
		command: ['docker', 'exec', '--env-file', '{envFile}', row.containerName, ...d.cmd],
		env,
		filename: `db/${row.id}.${d.ext}`
	};
}
export const dbTag = (id: string) => `db:${id}`;

// ---- runs --------------------------------------------------------------------------------------
/** Deletes every run record except the newest `keep` (the maintenance setting unless given). */
export function pruneRuns(db: Db = getDb(), keep = getMaintenance(db).backupRuns): number {
	const newest = db
		.select({ id: backupRun.id })
		.from(backupRun)
		.orderBy(desc(backupRun.startedAt), desc(backupRun.id))
		.limit(keep);
	return db.delete(backupRun).where(notInArray(backupRun.id, newest)).run().changes;
}
/** How many run records "clear history" would remove right now. */
export function countClearableRuns(db: Db = getDb()): number {
	return db
		.select({ id: backupRun.id })
		.from(backupRun)
		.where(
			and(
				ne(backupRun.status, 'running'),
				notInArray(
					backupRun.id,
					db
						.select({ id: backupRun.id })
						.from(backupRun)
						.where(and(eq(backupRun.kind, 'restore'), eq(backupRun.status, 'ok')))
				)
			)
		)
		.all().length;
}

/**
 * Empties the run history except what is still needed: running jobs and successful restores (their
 * directories are listed on the snapshots tab and removed from there).
 */
export function clearRuns(db: Db = getDb()): number {
	return db
		.delete(backupRun)
		.where(
			and(
				ne(backupRun.status, 'running'),
				notInArray(
					backupRun.id,
					db
						.select({ id: backupRun.id })
						.from(backupRun)
						.where(and(eq(backupRun.kind, 'restore'), eq(backupRun.status, 'ok')))
				)
			)
		)
		.run().changes;
}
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
function openRun(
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
function closeRun(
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
const STOPPED: RunError = 'stopped';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The consistent SQLite copy restic reads instead of the live file. It is made in small steps with
 * pauses: copying a large database in one go would stop the panel until it is done.
 */
export async function snapshotPanelDb(db: Db = getDb(), target = PANEL_COPY()): Promise<string> {
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	rmSync(target, { force: true });
	await db.$client.backup(target, { progress: () => COPY_PAGES });
	chmodSync(target, 0o600);
	return target;
}
/** 4 KB pages per step. */
const COPY_PAGES = 500;

type Deps = {
	db?: Db;
	agent?: AgentLike;
	now?: () => Date;
	docker?: (db: Db, only?: string) => Promise<DockerSource[]>;
	/** Writes the consistent copy of the panel database; returns where. */
	copyPanel?: (db: Db) => Promise<string>;
};
const depsOf = (deps: Deps) => ({
	db: deps.db ?? getDb(),
	a: agentOf(deps),
	now: deps.now ?? (() => new Date())
});

/** One operation per repository at a time; the next one waits instead of failing on restic's lock. */
const queues = new Map<string, Promise<unknown>>();
/** An operation runs or waits on the repository (a backup, a restore, a check…). */
export const repoBusy = (id: string): boolean => queues.has(id);
export async function inTurn<T>(
	repo: BackupRepo,
	emit: (line: string) => void,
	signal: AbortSignal,
	work: () => Promise<T>
): Promise<T> {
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

type Run = {
	db: Db;
	a: AgentLike;
	/** The agent of this server, where the E2E runs have a stand-in for restic only. */
	host: AgentLike | undefined;
	now: () => Date;
	emit: (line: string) => void;
	signal: AbortSignal;
	trigger: BackupRunRow['trigger'];
	docker: DockerSource[];
	/** A backup of one stack only (before a store update); else everything the plan says. */
	stack?: string;
	/** Why the Docker part could not be read; it counts as a failed part in every repository. */
	dockerError?: string;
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
const chosen = (db: Db, ids: readonly string[] | undefined): BackupRepo[] => {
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
/** The run kind of a backup as a whole: `backup`, or `backup:stack:<name>` for one stack. */
export const backupKind = (stack?: string): string => (stack ? `backup:stack:${stack}` : 'backup');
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
	let retention = 'retention not run';
	let downtime: string | null = null;
	let broken: string | null = null;
	let setFiles: string | null = null;
	const failedLabels = () => parts.filter((p) => p.status === 'failed').map((p) => p.label);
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
		// Docker could not be read: that part is missing, not skipped
		if (run.dockerError !== undefined) {
			const at = run.now().toISOString();
			emit(`docker failed: ${run.dockerError}`);
			parts.push({ label: 'docker', status: 'failed', startedAt: at, finishedAt: at });
		}
		for (const source of run.docker)
			if (!held.docker.includes(source)) await takeSource(source, false);
		await writeManifest();
		// Retention runs only after a complete backup: a partial one must not push the last complete
		// set out of the policy's window
		const outcome = backupOutcome(parts);
		// a part with warnings (files that could not be read, a database copied while it ran) may be
		// incomplete: the older backups stay until one is clean
		const warned = parts.filter((p) => p.status === 'warning').map((p) => p.label);
		if (outcome === 'ok') {
			// this backup is whole: it counts as such among the others
			if (setFiles) setStatus(repo.id, setFiles, 'ok', db);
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
		} else if (outcome === 'warning') {
			retention = `retention skipped: warnings in ${warned.join(', ')}, older snapshots are all kept`;
			emit(retention);
		} else {
			retention = 'retention skipped: the backup is incomplete, older snapshots are all kept';
			emit(retention);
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
	{ a, emit }: Run,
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
	try {
		await act('start');
		await answers(row, a);
		return await work();
	} finally {
		await act('stop').catch((e: unknown) => {
			emit(`db ${row.name}: not stopped again: ${message(e)}`);
			leftRunning(message(e));
		});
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
			if (includeData)
				await copyServerSettings(db, deps.agent).catch((e: unknown) =>
					emit(`server settings not copied: ${errMessage(e)}`)
				);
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
				dockerError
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
						return {
							result: r,
							record: {
								status: r.errors
									? 'failed'
									: r.suggestPrune || r.suggestRepairIndex
										? 'warning'
										: 'ok',
								log: `errors ${r.errors}${r.suggestPrune ? ', prune suggested' : ''}${r.suggestRepairIndex ? ', repair-index suggested' : ''}`,
								error: r.errors ? `${r.errors} errors` : null
							}
						};
					}
				);
				return result.errors ? [`${result.errors} errors`] : [];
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

export const resticStatus = (deps: Deps = {}) => agentOf(deps).call('restic.status', {});

/** Creates the repository (or opens the one that is there with its password) and stores it. */
export async function connectRepo(
	spec: ResticRepo,
	name = '',
	deps: Deps = {}
): Promise<{ existed: boolean; repo: BackupRepo }> {
	const { db, a } = depsOf(deps);
	const r = await a.call('restic.init', { repo: spec, ownFolder: true }, { timeoutMs: 180_000 });
	const placed: ResticRepo =
		spec.kind === 'local'
			? { ...spec, path: r.path ?? spec.path, mount: r.mount ?? undefined }
			: spec;
	const { target } = describeRepo(placed);
	if (listRepos(db).some((x) => describeRepo(x.spec).target === target))
		throw new RepoExistsError();
	const repo = addRepo(placed, name, db);
	registerSchedules(db);
	return { existed: r.existed, repo };
}
export class RepoExistsError extends Error {}

/** Deletes the files of a repository, then lets go of it; when they cannot be deleted it stays. */
export function wipeRepo(repo: BackupRepo, deps: Deps = {}): Job {
	const { db, a } = depsOf(deps);
	return startJob(
		'backup.wipe',
		async (emit, signal) => {
			if (isDefaultRepo(repo.spec)) throw new Error(m.backup_error_default_repo());
			const { path } = await inTurn(repo, emit, signal, () => {
				emit(`delete ${describeRepo(repo.spec).target}`);
				return a.call('restic.wipe', { repo: repo.spec }, { timeoutMs: UNLIMITED_MS });
			});
			removeRepo(repo.id, db);
			emit(`deleted ${path}; repository removed`);
			return { path };
		},
		{ exclusive: true }
	);
}

/**
 * Creates the server's own repository when it is missing; null when it is there or restic is not.
 * It has no password: it lies beside the data it protects, and a lost one would make it useless.
 */
export async function ensureDefaultRepo(deps: Deps = {}): Promise<BackupRepo | null> {
	const { db, a } = depsOf(deps);
	const missing = () => !listRepos(db).some((r) => isDefaultRepo(r.spec));
	if (!missing() || !(await resticStatus(deps)).installed) return null;
	const spec: ResticRepo = { kind: 'local', path: DEFAULT_REPO_PATH, password: '' };
	const r = await a.call('restic.init', { repo: spec, setAside: true }, { timeoutMs: 180_000 });
	if (r.movedTo) log.warn({ movedTo: r.movedTo }, 'backup repository with another password kept');
	if (!missing()) return null;
	// a server that already backs up elsewhere does not start filling its own disk unasked
	const first = !hasRepo(db);
	const repo = addRepo({ ...spec, mount: r.mount ?? undefined }, m.backup_default_name(), db);
	if (!first) updateRepo(repo.id, { scheduled: false }, db);
	registerSchedules(db);
	return getRepo(repo.id, db);
}

/** At start the agent may still be coming up: tries a few times. */
export async function ensureDefaultRepoOnBoot(waitMs = 10_000, tries = 6): Promise<void> {
	for (let n = 1; n <= tries; n++) {
		try {
			await ensureDefaultRepo();
			return;
		} catch (e) {
			if (n === tries) log.error({ err: e }, 'default backup repository not ready');
			else await new Promise((r) => setTimeout(r, waitMs).unref());
		}
	}
}

/** Reaches and opens a repository; creates nothing, so a missing disk never gets an empty one. */
export async function openRepo(
	repo: BackupRepo,
	deps: Deps = {},
	signal?: AbortSignal
): Promise<void> {
	const { db, a } = depsOf(deps);
	const r = await a.call('restic.open', { repo: repo.spec }, { timeoutMs: 180_000, signal });
	// repositories connected before disks were remembered
	if (repo.spec.kind === 'local' && !repo.spec.mount && r.mount)
		updateRepo(repo.id, { spec: { ...repo.spec, mount: r.mount } }, db);
}

/**
 * Every snapshot of the repository carrying every tag of `tags`, newest first. Review: the page read
 * `--latest 200`, which is 200 of each host and path (unbounded with a list of parts per backup)
 * and came in one answer; now the agent streams them in pages that each fit a frame.
 */
export async function listSnapshots(
	repo: BackupRepo,
	tags: string[] = [],
	deps: Deps = {},
	signal?: AbortSignal
): Promise<ResticSnapshot[]> {
	const list = await allSnapshots(repo, agentOf(deps), signal, tags);
	return list.sort((a, b) => (a.time === b.time ? 0 : a.time < b.time ? 1 : -1));
}

/** One snapshot by id or prefix, as the repository has it now; null when it has none. */
export async function findSnapshot(
	repo: BackupRepo,
	id: string,
	deps: Deps = {}
): Promise<ResticSnapshot | null> {
	const r = await agentOf(deps).call(
		'restic.snapshot',
		{ repo: repo.spec, id },
		{ timeoutMs: 600_000 }
	);
	return r.snapshot;
}

export const repoStats = (repo: BackupRepo, deps: Deps = {}) =>
	agentOf(deps).call('restic.stats', { repo: repo.spec }, { timeoutMs: 600_000 });

const shortId = (snapshot: string): string => snapshot.slice(0, 8);
/** A name of its own for every copy taken out of a snapshot: two never share a file. */
const copyName = (snapshot: string, at: Date): string =>
	`${shortId(snapshot)}-${at.toISOString().replace(/[:.]/g, '-')}`;

/** File snapshots that are restored already: snapshot id → its restores, newest first. */
export function restoredSnapshots(db: Db = getDb()): Map<string, BackupRunRow[]> {
	return Map.groupBy(
		listRestores(db).filter((r) => r.snapshotId !== null),
		(r) => r.snapshotId!
	);
}
/** Dumps taken out of snapshots: short snapshot id → the database's backups, newest first. */
export function pulledDumps(db: Db = getDb()): Map<string, DumpRow[]> {
	const idOf = (d: DumpRow) => /\/restic-([0-9a-f]{8})[^/]*$/.exec(d.path)?.[1] ?? '';
	const rows = db
		.select()
		.from(dbDump)
		.where(and(eq(dbDump.status, 'ok'), like(dbDump.path, '%/restic-%')))
		.orderBy(desc(dbDump.id))
		.all();
	return Map.groupBy(
		rows.filter((d) => idOf(d) !== ''),
		idOf
	);
}

/**
 * Restores a file snapshot (optionally only some paths) under DATA_DIR/restores/<snapshot>/. The
 * restores it replaces go only after the new one is complete.
 */
export function restoreFiles(
	repo: BackupRepo,
	snapshot: string,
	include: string[],
	deps: Deps = {},
	replaces: BackupRunRow[] = []
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.restore',
		async (emit, signal) => {
			const target = `${RESTORE_DIR()}/${copyName(snapshot, now())}`;
			const { result } = await inTurn(repo, emit, signal, () =>
				recorded({ db, now, signal }, repo.id, 'restore', 'manual', async () => {
					emit(`restore ${snapshot.slice(0, 8)} → ${target}`);
					const r = await a.call(
						'restic.restore',
						{ repo: repo.spec, snapshot, target, include },
						{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
					);
					return {
						result: r,
						record: {
							snapshotId: snapshot,
							bytes: r.bytesRestored,
							files: r.filesRestored,
							log: target
						}
					};
				})
			).catch(async (e: unknown) => {
				// half a restore is of no use and nothing would list it
				await a
					.call('fs.delete', { paths: [target], recursive: true }, { timeoutMs: UNLIMITED_MS })
					.catch(() => undefined);
				throw e;
			});
			emit(`restored ${result.filesRestored} files (${result.bytesRestored} bytes) to ${target}`);
			for (const old of replaces) emit(`deleted ${await deleteRestore(old, { db, agent: a })}`);
			return { ...result, target };
		},
		{ exclusive: true, cancellable: true }
	);
}

/**
 * Removes a finished restore: its directory under DATA_DIR/restores and the run record. The
 * snapshot in the repository is untouched, so the same files can be restored again.
 */
export async function deleteRestore(run: BackupRunRow, deps: Deps = {}): Promise<string> {
	const db = deps.db ?? getDb();
	const dir = run.log?.split('\n')[0] ?? '';
	if (run.kind !== 'restore' || run.status !== 'ok' || !dir.startsWith(`${RESTORE_DIR()}/`))
		throw new Error('not a restore directory');
	// review: only a folder already gone counts as removed; one the disk or the agent kept stays
	// listed, or its space would look freed while it is still taken
	await agentOf(deps)
		.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 600_000 })
		.catch((e: unknown) => {
			if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
		});
	rmSync(`${config.DATA_DIR}/restore-view/${run.id}.db`, { force: true });
	db.delete(backupRun).where(eq(backupRun.id, run.id)).run();
	return dir;
}

/** Finished restores still on disk: how many and the bytes under DATA_DIR/restores. */
export async function restoresUsage(
	deps: Deps = {}
): Promise<{ count: number; bytes: number; files: number }> {
	const db = deps.db ?? getDb();
	const count = listRestores(db).length;
	if (count === 0) return { count, bytes: 0, files: 0 };
	const du = await agentOf(deps).call('fs.du', { path: RESTORE_DIR() }, { timeoutMs: 600_000 });
	return { count, bytes: du.bytes, files: du.files };
}

/** Removes every finished restore directory and record (Settings › Maintenance). */
export async function clearRestores(
	deps: Deps = {}
): Promise<{ deleted: number; freedBytes: number }> {
	const db = deps.db ?? getDb();
	const usage = await restoresUsage(deps).catch(() => ({ count: 0, bytes: 0, files: 0 }));
	const runs = listRestores(db);
	let deleted = 0;
	const kept: string[] = [];
	for (const run of runs) {
		try {
			await deleteRestore(run, deps);
			deleted += 1;
		} catch (e) {
			kept.push(message(e));
		}
	}
	// what is really gone from the disk, not what was there before
	const after = await restoresUsage(deps).catch(() => null);
	const freedBytes = after ? Math.max(0, usage.bytes - after.bytes) : 0;
	if (kept.length)
		throw new Error(
			m.maintenance_restores_clear_failed({
				deleted,
				failed: kept.length,
				size: formatBytes(freedBytes),
				error: kept[0]
			})
		);
	return { deleted, freedBytes };
}

/** Forgets the given snapshots and prunes the repository, as a job with a `forget` run record. */
export function forgetSnapshots(repo: BackupRepo, ids: string[], deps: Deps = {}): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.forget',
		async (emit, signal) => {
			const { result: removed } = await inTurn(repo, emit, signal, () =>
				recorded({ db, now, signal }, repo.id, 'forget', 'manual', async () => {
					// a backup some of whose parts go by hand is no longer whole
					const touched = new Set(filesOfSetParts(repo.id, ids, db).values());
					for (const id of ids) touched.delete(id);
					let n = 0;
					for (let i = 0; i < ids.length; i += 100) {
						const chunk = ids.slice(i, i + 100);
						emit(`restic forget ${chunk.map((s) => s.slice(0, 8)).join(' ')}`);
						const r = await a.call(
							'restic.forget-snapshots',
							{ repo: repo.spec, snapshots: chunk, prune: i + 100 >= ids.length },
							{ timeoutMs: UNLIMITED_MS, signal, onEvent: progressLines(emit) }
						);
						n += r.removed;
						// review: let go by hand, they are parts of nothing any more
						forgetSetParts(repo.id, chunk, db);
					}
					for (const filesId of touched) setStatus(repo.id, filesId, 'partial', db);
					return { result: n, record: { log: `removed ${n} snapshots` } };
				})
			);
			emit(`removed ${removed} snapshots`);
			return { removed };
		},
		{ exclusive: true, cancellable: true }
	);
}

/** Every snapshot of a repository: the agent sends them in pages (one answer has a size limit). */
async function allSnapshots(
	repo: BackupRepo,
	a: AgentLike,
	signal?: AbortSignal,
	tags: string[] = []
): Promise<ResticSnapshot[]> {
	const out: ResticSnapshot[] = [];
	const page = z.object({ snapshots: z.array(resticSnapshot) });
	const { count } = await a.call(
		'restic.snapshot-list',
		{ repo: repo.spec, tags },
		{
			timeoutMs: 600_000,
			signal,
			onEvent: (_e, data) => {
				const p = page.safeParse(data);
				if (p.success) out.push(...p.data.snapshots);
			}
		}
	);
	// a page lost on the way would make what it held look let go of
	if (out.length !== count) throw new Error(`snapshot list incomplete: ${out.length} of ${count}`);
	return out;
}

/**
 * Applies the policy to whole backups: restic would apply it to each group of snapshots with the
 * same tags, and keep the files of one day and the databases of another. The parts of one backup
 * are the runs this panel recorded under it, and its list of parts; what no record names is grouped
 * by its tags, as restic groups it.
 */
export async function keepWholeBackups(
	repo: BackupRepo,
	policy: ResticPolicy,
	prune: boolean,
	{
		db,
		a,
		signal,
		emit
	}: { db: Db; a: AgentLike; signal: AbortSignal; emit: (line: string) => void }
): Promise<{ kept: number; removed: number; pruned: boolean }> {
	// review: every snapshot of the repository, not the last ones of each path (a list cut short
	// left parts without their backup, and pending ones unseen)
	const snapshots = await allSnapshots(repo, a, signal);
	// parts let go elsewhere (by hand, by another panel) are no parts any more
	reconcileSets(repo.id, new Set(snapshots.map((s) => s.id)), db);
	// a run cut short first finishes what it began; weighed again, the policy could keep the rest
	// of a backup it had let go of in part. restic forgets none of a list with one that is gone:
	// only those still there are asked for
	const owed = getSetting('retention_pending', db)?.[repo.id] ?? [];
	const listed = new Set(snapshots.map((s) => s.id));
	const left = owed.filter((id) => listed.has(id));
	const pruneDue = (due: boolean) => {
		const now = { ...(getSetting('retention_prune_due', db) ?? {}) };
		if (due) now[repo.id] = true;
		else delete now[repo.id];
		setSetting('retention_prune_due', now, db);
	};
	const forgetting = async (ids: string[], pruneLast: boolean) => {
		const pending = getSetting('retention_pending', db) ?? {};
		setSetting('retention_pending', { ...pending, [repo.id]: ids }, db);
		// review: the data of what goes stays in the repository until a prune: owed until one ran,
		// whatever ends the run in between
		pruneDue(true);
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
	};
	if (left.length) {
		emit(`retention: finishing ${left.length} snapshots a run cut short began to let go of`);
		await forgetting(left, false);
	}
	const gone = new Set(left);
	const mine = snapshots.filter((s) => s.hostname === hostname() && !gone.has(s.id));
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
	const byShort = new Map([...byId.values()].map((s) => [s.id.slice(0, 16), s.id]));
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
			rank: outcome === 'ok' ? 0 : outcome === null ? 1 : 2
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
	const forget = retentionForget(mine, hostname(), setOf, policy, keep);
	const due = getSetting('retention_prune_due', db)?.[repo.id] === true;
	if (forget.length) await forgetting(forget, prune);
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
	if (prune && (forget.length > 0 || due)) pruneDue(false);
	return {
		kept: mine.length - forget.length,
		removed: left.length + forget.length,
		pruned: prune && (forget.length > 0 || due)
	};
}

/**
 * Pulls a database dump out of a snapshot into the dumps folder so the Databases page can restore
 * it. The dumps it replaces go only after the new one is complete.
 */
export function pullDatabaseDump(
	repo: BackupRepo,
	row: DatabaseRow,
	snapshot: string,
	deps: Deps = {},
	replaces: DumpRow[] = []
): Job {
	const { db, a, now } = depsOf(deps);
	return startJob(
		'backup.pull-dump',
		async (emit, signal) => {
			const s = databaseStdin(row);
			const ext = s.filename.slice(s.filename.lastIndexOf('.') + 1);
			const outFile = `${DUMPS_DIR()}/${row.id}/restic-${copyName(snapshot, now())}.${ext}`;
			await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
			const r = await inTurn(repo, emit, signal, () => {
				emit(`restic dump ${snapshot.slice(0, 8)} ${s.filename} → ${outFile}`);
				return a.call(
					'restic.dump',
					{ repo: repo.spec, snapshot, path: `/${s.filename}`, outFile },
					{ timeoutMs: UNLIMITED_MS, signal }
				);
			}).catch(async (e: unknown) => {
				// half a dump is of no use and nothing would list it
				await a.call('fs.delete', { paths: [outFile], recursive: false }).catch(() => undefined);
				throw e;
			});
			const dump = db
				.insert(dbDump)
				.values({
					databaseId: row.id,
					path: outFile,
					size: r.bytes,
					status: 'ok',
					createdAt: now().toISOString(),
					finishedAt: now().toISOString()
				})
				.returning()
				.get();
			emit(`dump ready (${r.bytes} bytes)`);
			for (const old of replaces) {
				await deleteDump(old, db, a);
				emit(`deleted ${old.path}`);
			}
			return { dumpId: dump.id, path: outFile, bytes: r.bytes };
		},
		{ exclusive: true, cancellable: true }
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
	repos: { id: string; name: string; lastGoodAt: string | null; since: string }[];
} {
	if (!getPlan(db).enabled) return { staleHours: STALE_HOURS, repos: [] };
	const planAt =
		db.select({ at: setting.updatedAt }).from(setting).where(eq(setting.key, 'backup_plan')).get()
			?.at ?? '';
	return {
		staleHours: planStaleHours(db),
		repos: listRepos(db)
			.filter((r) => r.scheduled)
			.map((r) => ({
				id: r.id,
				name: r.name,
				since: r.createdAt > planAt ? r.createdAt : planAt,
				lastGoodAt:
					db
						.select({ at: backupRun.startedAt })
						.from(backupRun)
						.where(
							and(
								eq(backupRun.repoId, r.id),
								inArray(backupRun.kind, ['backup', 'files']),
								inArray(backupRun.status, ['ok', 'warning'])
							)
						)
						.orderBy(desc(backupRun.id))
						.limit(1)
						.get()?.at ?? null
			}))
	};
}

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
