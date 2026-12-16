// Backups: one restic repository (local / SFTP / S3) chosen in the panel, a cron plan that backs up
// the panel data, hosted apps, sites and managed databases, retention per tag group and a weekly
// check. Runs are recorded in `backup_run`; the repository spec is encrypted at rest with APP_KEY.
// Under ATC_E2E_FAKE_STATS=1 an in-memory fake stands in for the agent.
import { and, desc, eq, ne, notInArray } from 'drizzle-orm';
import { agent } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import {
	listDatabases,
	dumpCommand,
	secretsOf,
	DUMPS_DIR,
	type DatabaseRow
} from '#lib/server/databases.js';
import { SNAPSHOT_LIMIT } from '#lib/backups.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { backupRun, dbDump } from '#lib/server/db/schema.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { log } from '#lib/server/log.js';
import { getMaintenance } from '#lib/server/maintenance-settings.js';
import { schedule } from '#lib/server/scheduler.js';
import {
	deleteSetting,
	getSetting,
	setSetting,
	settingSchemas,
	type SettingValue
} from '#lib/server/settings.js';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { APPS_DIR } from '#lib/server/apps.js';
import { SITES_DIR } from '#lib/server/sites.js';
import {
	resticRepo,
	type OpName,
	type OpParams,
	type OpResult,
	type ResticRepo,
	type ResticSnapshot
} from '#lib/shared/agent/ops.js';

export type BackupPlan = SettingValue<'backup_plan'>;
export type BackupRunRow = typeof backupRun.$inferSelect;
export type AgentLike = {
	call<N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts?: {
			timeoutMs?: number;
			onEvent?: (event: string, data: unknown) => void;
			signal?: AbortSignal;
		}
	): Promise<OpResult<N>>;
};

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
export const DEFAULT_PLAN: BackupPlan = settingSchemas.backup_plan.parse({});
export const PANEL_COPY = () => `${config.DATA_DIR}/backup/panel.db`;
export const RESTORE_DIR = () => `${config.DATA_DIR}/restores`;
/** Hooks other modules (notifications) attach to. */
export const backupHooks: { finished: ((run: BackupRunRow) => void)[] } = { finished: [] };

// ---- fake --------------------------------------------------------------------------------------
const fakeState = {
	installed: false,
	version: '0.20.0',
	initialized: false,
	password: null as string | null,
	snapshots: [] as ResticSnapshot[],
	failNext: null as string | null
};
export function fakeRestic(): typeof fakeState {
	return fakeState;
}
function fakeSnapshot(tags: string[], paths: string[]): ResticSnapshot {
	const id = Math.random().toString(16).slice(2).padEnd(64, '0');
	return {
		id,
		shortId: id.slice(0, 8),
		time: new Date().toISOString(),
		hostname: 'fake',
		paths,
		tags,
		summary: {
			totalBytesProcessed: 1_048_576 * (tags.includes('files') ? 48 : 3),
			totalFilesProcessed: tags.includes('files') ? 1200 : 1,
			dataAdded: 262_144
		}
	};
}
const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		await new Promise((r) => setTimeout(r, 20));
		if (fakeState.failNext) {
			const msg = fakeState.failNext;
			fakeState.failNext = null;
			throw new Error(msg);
		}
		switch (op) {
			case 'restic.status':
				return {
					installed: fakeState.installed,
					version: fakeState.installed ? fakeState.version : null
				} as OpResult<typeof op>;
			case 'restic.install':
				opts?.onEvent?.('progress', { phase: 'download', pct: 100 });
				fakeState.installed = true;
				return { ok: true, version: fakeState.version } as OpResult<typeof op>;
			case 'restic.init': {
				const { repo } = params as OpParams<'restic.init'>;
				const existed = fakeState.initialized;
				if (existed && fakeState.password !== repo.password)
					throw new Error('wrong password or no key found');
				fakeState.initialized = true;
				fakeState.password = repo.password;
				return { ok: true, id: existed ? null : 'fake-repo', existed } as OpResult<typeof op>;
			}
			case 'restic.backup': {
				const p = params as OpParams<'restic.backup'>;
				opts?.onEvent?.('progress', { percent: 50, filesDone: 600, bytesDone: 1, totalBytes: 2 });
				const s = fakeSnapshot(
					p.tags,
					p.stdinCommand ? [`/${p.stdinFilename ?? 'stdin'}`] : p.paths
				);
				fakeState.snapshots.unshift(s);
				return {
					ok: true,
					snapshotId: s.id,
					filesNew: 10,
					filesChanged: 2,
					filesUnmodified: 1188,
					dataAdded: 262_144,
					totalBytesProcessed: s.summary!.totalBytesProcessed,
					totalFilesProcessed: s.summary!.totalFilesProcessed,
					durationSec: 1.5,
					warnings: []
				} as OpResult<typeof op>;
			}
			case 'restic.snapshots': {
				const p = params as OpParams<'restic.snapshots'>;
				const list = fakeState.snapshots.filter((s) => p.tags.every((t) => s.tags.includes(t)));
				return { snapshots: list } as OpResult<typeof op>;
			}
			case 'restic.forget':
				return { ok: true, removed: 0, kept: fakeState.snapshots.length } as OpResult<typeof op>;
			case 'fs.du':
				return { bytes: 3 * 1024 * 1024, files: 42 } as OpResult<typeof op>;
			case 'restic.forget-snapshots': {
				const ids = (params as OpParams<'restic.forget-snapshots'>).snapshots;
				const before = fakeState.snapshots.length;
				fakeState.snapshots = fakeState.snapshots.filter(
					(s) => !ids.some((id) => s.id === id || s.id.startsWith(id))
				);
				opts?.onEvent?.('log', {
					line: `removed ${before - fakeState.snapshots.length} snapshots`
				});
				return { ok: true, removed: before - fakeState.snapshots.length } as OpResult<typeof op>;
			}
			case 'restic.check':
				opts?.onEvent?.('log', { line: 'no errors were found' });
				return { ok: true, errors: 0, suggestPrune: false, suggestRepairIndex: false } as OpResult<
					typeof op
				>;
			case 'restic.restore':
				return { ok: true, filesRestored: 1200, bytesRestored: 50_331_648 } as OpResult<typeof op>;
			case 'restic.dump':
				return { ok: true, bytes: 3_145_728 } as OpResult<typeof op>;
			case 'restic.stats':
				return {
					totalSize: 50_331_648,
					totalFileCount: 1200,
					snapshotsCount: fakeState.snapshots.length,
					rawSize: 12_582_912
				} as OpResult<typeof op>;
			case 'restic.unlock':
				return { ok: true } as OpResult<typeof op>;
			default:
				return { ok: true } as OpResult<typeof op>;
		}
	}
};
const agentOf = (deps: { agent?: AgentLike }) => deps.agent ?? (fake() ? fakeAgent : agent);

// ---- settings ----------------------------------------------------------------------------------
export function getRepo(db: Db = getDb()): ResticRepo | null {
	const enc = getSetting('backup_repo_enc', db);
	if (!enc) return null;
	try {
		return resticRepo.parse(JSON.parse(decryptSecret(enc)));
	} catch (e) {
		log.error({ err: e }, 'backup repository setting unreadable');
		return null;
	}
}
export function setRepo(repo: ResticRepo, db: Db = getDb()): void {
	setSetting('backup_repo_enc', encryptSecret(JSON.stringify(resticRepo.parse(repo))), db);
}
export function clearRepo(db: Db = getDb()): void {
	deleteSetting('backup_repo_enc', db);
	registerSchedules(db);
}
/** Repository description without secrets, for the UI. */
export function describeRepo(repo: ResticRepo): { kind: ResticRepo['kind']; target: string } {
	switch (repo.kind) {
		case 'local':
			return { kind: 'local', target: repo.path };
		case 'sftp':
			return {
				kind: 'sftp',
				target: `${repo.user}@${repo.host}:${repo.port}${repo.path.startsWith('/') ? '' : '/~/'}${repo.path}`
			};
		case 's3':
			return {
				kind: 's3',
				target: `${repo.endpoint}/${repo.bucket}${repo.prefix ? `/${repo.prefix}` : ''}`
			};
	}
}
export function getPlan(db: Db = getDb()): BackupPlan {
	return getSetting('backup_plan', db) ?? DEFAULT_PLAN;
}
export function setPlan(plan: BackupPlan, db: Db = getDb()): void {
	setSetting('backup_plan', plan, db);
	registerSchedules(db);
}

// ---- what gets backed up -----------------------------------------------------------------------
export function filesSelection(plan: BackupPlan): { paths: string[]; exclude: string[] } {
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
		'**/node_modules',
		'**/.cache',
		'**/.npm',
		`${APPS_DIR}/*/releases`,
		`${SITES_DIR}/*/releases`,
		...plan.exclude
	];
	return { paths: [...new Set(paths)], exclude };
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
	return db.select().from(backupRun).orderBy(desc(backupRun.startedAt)).limit(limit).all();
}
export function getRun(id: number, db: Db = getDb()): BackupRunRow | undefined {
	return db.select().from(backupRun).where(eq(backupRun.id, id)).get();
}
export function lastRun(kind: string, db: Db = getDb()): BackupRunRow | undefined {
	return db
		.select()
		.from(backupRun)
		.where(eq(backupRun.kind, kind))
		.orderBy(desc(backupRun.startedAt))
		.limit(1)
		.get();
}
function openRun(db: Db, kind: string, trigger: BackupRunRow['trigger'], now: Date): BackupRunRow {
	return db
		.insert(backupRun)
		.values({ kind, trigger, status: 'running', startedAt: now.toISOString() })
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
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The consistent SQLite copy restic reads instead of the live file. */
export function snapshotPanelDb(db: Db = getDb(), target = PANEL_COPY()): string {
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	rmSync(target, { force: true }); // VACUUM INTO refuses an existing file
	db.$client.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
	return target;
}

type Deps = { db?: Db; agent?: AgentLike; now?: () => Date };

/** Backs up files and every managed database, then applies retention. One run at a time. */
export function runBackup(trigger: BackupRunRow['trigger'], deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = agentOf(deps);
	const now = deps.now ?? (() => new Date());
	return startJob(
		'backup.run',
		async (emit) => {
			const repo = getRepo(db);
			if (!repo) throw new Error('no backup repository configured');
			const plan = getPlan(db);
			const results: { kind: string; status: BackupRunRow['status'] }[] = [];
			const progress = (_e: string, d: unknown) => {
				const p = d as { percent?: number; bytesDone?: number; totalBytes?: number; line?: string };
				if (typeof p.line === 'string') emit(p.line);
				else if (typeof p.percent === 'number' && p.percent % 10 === 0)
					emit(`  ${p.percent}% (${p.bytesDone ?? 0}/${p.totalBytes ?? 0} bytes)`);
			};

			// 1. files
			const filesRun = openRun(db, 'files', trigger, now());
			try {
				const { paths, exclude } = filesSelection(plan);
				if (plan.includeData && !fake()) emit(`panel db copy: ${snapshotPanelDb(db)}`);
				emit(`backup files: ${paths.join(' ')}`);
				const r = await a.call(
					'restic.backup',
					{
						repo,
						paths,
						exclude,
						tags: ['files'],
						stdinCommand: undefined,
						stdinEnv: undefined,
						stdinFilename: undefined,
						host: undefined
					},
					{ timeoutMs: 24 * 3_600_000, onEvent: progress }
				);
				for (const w of r.warnings.slice(0, 20)) emit(`  warning: ${w}`);
				const status = r.warnings.length ? 'warning' : 'ok';
				closeRun(
					db,
					filesRun,
					{
						status,
						snapshotId: r.snapshotId,
						bytes: r.totalBytesProcessed,
						files: r.totalFilesProcessed,
						log: `new ${r.filesNew}, changed ${r.filesChanged}, unchanged ${r.filesUnmodified}, added ${r.dataAdded} bytes`
					},
					now()
				);
				emit(
					`files: snapshot ${r.snapshotId?.slice(0, 8) ?? '-'} (${r.totalFilesProcessed} files, ${r.totalBytesProcessed} bytes)`
				);
				results.push({ kind: 'files', status });
			} catch (e) {
				closeRun(db, filesRun, { status: 'failed', error: message(e) }, now());
				emit(`files failed: ${message(e)}`);
				results.push({ kind: 'files', status: 'failed' });
			}

			// 2. databases
			if (plan.includeDatabases) {
				for (const row of listDatabases(db)) {
					const run = openRun(db, dbTag(row.id), trigger, now());
					try {
						const s = databaseStdin(row);
						emit(`backup database ${row.name}`);
						const r = await a.call(
							'restic.backup',
							{
								repo,
								paths: [],
								exclude: [],
								tags: ['db', dbTag(row.id)],
								stdinCommand: s.command,
								stdinEnv: s.env,
								stdinFilename: s.filename,
								host: undefined
							},
							{ timeoutMs: 6 * 3_600_000, onEvent: progress }
						);
						closeRun(
							db,
							run,
							{
								status: r.warnings.length ? 'warning' : 'ok',
								snapshotId: r.snapshotId,
								bytes: r.totalBytesProcessed,
								files: 1,
								log: r.warnings.slice(0, 5).join('\n')
							},
							now()
						);
						emit(
							`db ${row.name}: snapshot ${r.snapshotId?.slice(0, 8) ?? '-'} (${r.totalBytesProcessed} bytes)`
						);
						results.push({ kind: dbTag(row.id), status: 'ok' });
					} catch (e) {
						closeRun(db, run, { status: 'failed', error: message(e) }, now());
						emit(`db ${row.name} failed: ${message(e)}`);
						results.push({ kind: dbTag(row.id), status: 'failed' });
					}
				}
			}

			// 3. retention (skipped when everything failed: nothing new to keep)
			if (results.some((r) => r.status !== 'failed')) {
				const run = openRun(db, 'forget', trigger, now());
				try {
					emit('apply retention');
					const r = await a.call(
						'restic.forget',
						{ repo, policy: plan.policy, tags: [], prune: true, dryRun: false },
						{ timeoutMs: 12 * 3_600_000, onEvent: progress }
					);
					closeRun(db, run, { status: 'ok', log: `kept ${r.kept}, removed ${r.removed}` }, now());
					emit(`retention: kept ${r.kept}, removed ${r.removed}`);
				} catch (e) {
					closeRun(db, run, { status: 'failed', error: message(e) }, now());
					emit(`retention failed: ${message(e)}`);
				}
			}
			// 4. the run records themselves do not grow without bound
			const pruned = pruneRuns(db);
			if (pruned > 0) emit(`run history: removed ${pruned} old records`);
			const failed = results.filter((r) => r.status === 'failed');
			if (failed.length === results.length)
				throw new Error(`backup failed: ${failed.map((f) => f.kind).join(', ')}`);
			return { results };
		},
		{ exclusive: true }
	);
}

/** Weekly structure check with a rotating read-data subset so every pack is read once in 12 weeks. */
export function runCheck(trigger: BackupRunRow['trigger'], deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = agentOf(deps);
	const now = deps.now ?? (() => new Date());
	return startJob(
		'backup.check',
		async (emit) => {
			const repo = getRepo(db);
			if (!repo) throw new Error('no backup repository configured');
			const week = Math.floor(now().getTime() / (7 * 86_400_000));
			const subset = `${(week % 12) + 1}/12`;
			const run = openRun(db, 'check', trigger, now());
			try {
				emit(`restic check --read-data-subset=${subset}`);
				const r = await a.call(
					'restic.check',
					{ repo, readDataSubset: subset },
					{
						timeoutMs: 12 * 3_600_000,
						onEvent: (_e, d) => emit(String((d as { line?: string }).line ?? ''))
					}
				);
				const status = r.errors
					? 'failed'
					: r.suggestPrune || r.suggestRepairIndex
						? 'warning'
						: 'ok';
				closeRun(
					db,
					run,
					{
						status,
						log: `errors ${r.errors}${r.suggestPrune ? ', prune suggested' : ''}${r.suggestRepairIndex ? ', repair-index suggested' : ''}`,
						error: r.errors ? `${r.errors} errors` : null
					},
					now()
				);
				if (r.errors) throw new Error(`check found ${r.errors} errors`);
				return r;
			} catch (e) {
				if (run.status === 'running')
					closeRun(db, run, { status: 'failed', error: message(e) }, now());
				throw e;
			}
		},
		{ exclusive: true }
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
			return r;
		},
		{ exclusive: true }
	);
}

export const resticStatus = (deps: Deps = {}) => agentOf(deps).call('restic.status', {});

/** Saves the repo and initialises it (or verifies the password when it already exists). */
export async function connectRepo(
	repo: ResticRepo,
	deps: Deps = {}
): Promise<{ existed: boolean }> {
	const db = deps.db ?? getDb();
	const r = await agentOf(deps).call('restic.init', { repo }, { timeoutMs: 180_000 });
	setRepo(repo, db);
	registerSchedules(db);
	return { existed: r.existed };
}

export async function listSnapshots(
	tags: string[] = [],
	deps: Deps = {}
): Promise<ResticSnapshot[]> {
	const db = deps.db ?? getDb();
	const repo = getRepo(db);
	if (!repo) return [];
	return (
		await agentOf(deps).call(
			'restic.snapshots',
			{ repo, tags, limit: SNAPSHOT_LIMIT },
			{ timeoutMs: 300_000 }
		)
	).snapshots;
}

export const repoStats = async (deps: Deps = {}) => {
	const repo = getRepo(deps.db ?? getDb());
	return repo ? agentOf(deps).call('restic.stats', { repo }, { timeoutMs: 600_000 }) : null;
};

/** Restores a file snapshot (optionally only some paths) under DATA_DIR/restores/<snapshot>/. */
export function restoreFiles(snapshot: string, include: string[], deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = agentOf(deps);
	const now = deps.now ?? (() => new Date());
	return startJob(
		'backup.restore',
		async (emit) => {
			const repo = getRepo(db);
			if (!repo) throw new Error('no backup repository configured');
			const target = `${RESTORE_DIR()}/${snapshot.slice(0, 8)}-${now().toISOString().replace(/[:.]/g, '-')}`;
			const run = openRun(db, 'restore', 'manual', now());
			try {
				emit(`restore ${snapshot.slice(0, 8)} → ${target}`);
				const r = await a.call(
					'restic.restore',
					{ repo, snapshot, target, include },
					{
						timeoutMs: 24 * 3_600_000,
						onEvent: (_e, d) => {
							const p = d as { percent?: number; line?: string };
							if (p.line) emit(p.line);
							else if (typeof p.percent === 'number' && p.percent % 10 === 0)
								emit(`  ${p.percent}%`);
						}
					}
				);
				closeRun(
					db,
					run,
					{
						status: 'ok',
						snapshotId: snapshot,
						bytes: r.bytesRestored,
						files: r.filesRestored,
						log: target
					},
					now()
				);
				emit(`restored ${r.filesRestored} files (${r.bytesRestored} bytes) to ${target}`);
				return { ...r, target };
			} catch (e) {
				closeRun(db, run, { status: 'failed', error: message(e) }, now());
				throw e;
			}
		},
		{ exclusive: true }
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
	await agentOf(deps)
		.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 600_000 })
		.catch(() => undefined);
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
	for (const run of runs) {
		await deleteRestore(run, deps);
		deleted += 1;
	}
	return { deleted, freedBytes: usage.bytes };
}

/** Forgets the given snapshots and prunes the repository, as a job with a `forget` run record. */
export function forgetSnapshots(ids: string[], deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = agentOf(deps);
	const now = deps.now ?? (() => new Date());
	return startJob(
		'backup.forget',
		async (emit) => {
			const repo = getRepo(db);
			if (!repo) throw new Error('no backup repository configured');
			const run = openRun(db, 'forget', 'manual', now());
			try {
				let removed = 0;
				for (let i = 0; i < ids.length; i += 100) {
					const chunk = ids.slice(i, i + 100);
					emit(`restic forget ${chunk.map((s) => s.slice(0, 8)).join(' ')}`);
					const r = await a.call(
						'restic.forget-snapshots',
						{ repo, snapshots: chunk, prune: i + 100 >= ids.length },
						{
							timeoutMs: 12 * 3_600_000,
							onEvent: (_e, d) => emit(String((d as { line?: string }).line ?? ''))
						}
					);
					removed += r.removed;
				}
				closeRun(db, run, { status: 'ok', log: `removed ${removed} snapshots` }, now());
				emit(`removed ${removed} snapshots`);
				return { removed };
			} catch (e) {
				closeRun(db, run, { status: 'failed', error: message(e) }, now());
				throw e;
			}
		},
		{ exclusive: true }
	);
}

/** Pulls a database dump out of a snapshot into the dumps folder so the Databases page can restore it. */
export function pullDatabaseDump(row: DatabaseRow, snapshot: string, deps: Deps = {}): Job {
	const db = deps.db ?? getDb();
	const a = agentOf(deps);
	const now = deps.now ?? (() => new Date());
	return startJob(
		'backup.pull-dump',
		async (emit) => {
			const repo = getRepo(db);
			if (!repo) throw new Error('no backup repository configured');
			const s = databaseStdin(row);
			const ext = s.filename.slice(s.filename.lastIndexOf('.') + 1);
			const outFile = `${DUMPS_DIR()}/${row.id}/restic-${snapshot.slice(0, 8)}.${ext}`;
			await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${row.id}` }).catch(() => undefined);
			emit(`restic dump ${snapshot.slice(0, 8)} ${s.filename} → ${outFile}`);
			const r = await a.call(
				'restic.dump',
				{ repo, snapshot, path: `/${s.filename}`, outFile },
				{ timeoutMs: 6 * 3_600_000 }
			);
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
			return { dumpId: dump.id, path: outFile, bytes: r.bytes };
		},
		{ exclusive: true }
	);
}

// ---- schedule ----------------------------------------------------------------------------------
export function registerSchedules(db: Db = getDb()): void {
	const plan = getPlan(db);
	const configured = getRepo(db) !== null;
	schedule('backup', plan.enabled && configured ? plan.cron : '', () => {
		try {
			return Promise.resolve(runBackup('schedule', { db }));
		} catch (e) {
			log.warn({ err: e }, 'scheduled backup skipped');
			return Promise.resolve();
		}
	});
	schedule(
		'backup.check',
		plan.enabled && configured && plan.checkCron ? plan.checkCron : '',
		() => {
			try {
				return Promise.resolve(runCheck('schedule', { db }));
			} catch (e) {
				log.warn({ err: e }, 'scheduled check skipped');
				return Promise.resolve();
			}
		}
	);
}
