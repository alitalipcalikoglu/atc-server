// Read side of the Backups page: one loader per tab that turns the backup service into the plain
// view models the components render, plus the attention check the panel home shows.
import { listDatabaseNames } from '#lib/server/databases.js';
import { Cached } from '#lib/server/cache.js';
import {
	describeRepo,
	filesSelection,
	getPlan,
	getRepo,
	lastRun,
	listRestores,
	listRuns,
	listSnapshots,
	repoStats,
	resticStatus,
	backupHooks,
	type BackupPlan,
	countClearableRuns
} from '#lib/server/backups.js';
import { nextRun, parseCron } from '#lib/server/cron.js';
import {
	backupIssues,
	runSeconds,
	type BackupIssue,
	type BackupTab,
	type PolicyValues,
	type RepoKind,
	type RunStatus,
	type SnapshotFilter
} from '#lib/backups.js';

const soft = <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);

export type PlanView = {
	enabled: boolean;
	cron: string;
	checkCron: string;
	includeData: boolean;
	includeApps: boolean;
	includeSites: boolean;
	includeDatabases: boolean;
	extraPaths: string[];
	exclude: string[];
	policy: PolicyValues;
};
export type RunView = {
	id: number;
	kind: string;
	trigger: 'schedule' | 'manual';
	status: RunStatus;
	startedAt: string;
	seconds: number | null;
	bytes: number;
	files: number;
	snapshotId: string | null;
	error: string | null;
	/** Restore directory for restore rows; empty for the others (see runView). */
	log: string;
};
export type SnapshotView = {
	id: string;
	shortId: string;
	time: string;
	hostname: string;
	paths: string[];
	tags: string[];
	bytes: number | null;
};
export type BackupData = {
	installed: boolean;
	version: string | null;
	repo: { kind: RepoKind; target: string; passwordless: boolean } | null;
	plan: PlanView;
	databases: { id: string; name: string }[];
	selection: { paths: string[]; exclude: string[] };
	nextRuns: string[];
	nextCheck: string | null;
	runs: RunView[];
	/** The newest file run (overview only); the "last backup" tile. */
	lastFiles: RunView | null;
	/** Repository size and count, and when restic measured them (cached). */
	stats: { size: number; snapshots: number; at: string } | null;
	snapshots: SnapshotView[] | null;
	restores: RunView[];
	/** Overview: how many records "clear history" removes (the table shows a window of 30). */
	runsClearable: number;
	/** Snapshots: the filter the list is under, so "delete all" removes what is shown. */
	snapshotFilter: SnapshotFilter;
};

export function planView(plan: BackupPlan): PlanView {
	return {
		enabled: plan.enabled,
		cron: plan.cron,
		checkCron: plan.checkCron,
		includeData: plan.includeData,
		includeApps: plan.includeApps,
		includeSites: plan.includeSites,
		includeDatabases: plan.includeDatabases,
		extraPaths: plan.extraPaths,
		exclude: plan.exclude,
		policy: { ...plan.policy }
	};
}

/** The next `count` matching minutes of a cron expression; empty when it is invalid or off. */
export function upcoming(expr: string, count: number, from = new Date()): string[] {
	if (!expr.trim()) return [];
	try {
		const cron = parseCron(expr);
		const out: string[] = [];
		let cursor = from;
		while (out.length < count) {
			const next = nextRun(cron, cursor);
			if (!next) break;
			out.push(next.toISOString());
			cursor = next;
		}
		return out;
	} catch {
		return [];
	}
}

function runView(row: ReturnType<typeof listRuns>[number]): RunView {
	return {
		id: row.id,
		kind: row.kind,
		trigger: row.trigger,
		status: row.status,
		startedAt: row.startedAt,
		seconds: runSeconds(row.startedAt, row.finishedAt),
		bytes: row.bytes,
		files: row.files,
		snapshotId: row.snapshotId,
		error: row.error,
		// a restore's "log" is its directory and is shown in the row; a run's log is fetched when
		// its dialog opens (GET /api/backups/runs/:id/log), not shipped with the list
		log: row.kind === 'restore' ? row.log : ''
	};
}

const filterTags: Record<SnapshotFilter, string[]> = { all: [], files: ['files'], db: ['db'] };

// Both restic reads walk the repository (minutes on a big one), so they live in the cache: every
// finished run, the repository actions and the card's "Yenile" drop them; the TTL only bounds drift
// from changes made outside the panel.
const RESTIC_TTL_MS = 6 * 60 * 60_000;
const statsCache = new Cached('restic.stats', ['backups'], RESTIC_TTL_MS, () => repoStats());
const snapshotsCache = new Cached('restic.snapshots', ['backups'], RESTIC_TTL_MS, () =>
	listSnapshots()
);
export function invalidateBackupCaches(): void {
	statsCache.invalidate();
	snapshotsCache.invalidate();
}
backupHooks.finished.push(() => invalidateBackupCaches());

/** Loads only what the tab shows. */
export async function loadBackups(
	tab: BackupTab,
	filter: SnapshotFilter = 'all'
): Promise<BackupData> {
	// the plan tab shows nothing of restic itself
	const status = tab === 'plan' ? null : await soft(resticStatus());
	const repo = getRepo();
	const plan = getPlan();
	const ready = status?.installed === true && repo !== null;
	const databases = listDatabaseNames();
	const [stats, all] = await Promise.all([
		tab === 'overview' && ready ? soft(statsCache.get()) : null,
		tab === 'snapshots' && ready ? soft(snapshotsCache.get()) : null
	]);
	// one cached list for every filter; the tags are on the rows
	const tags = filterTags[filter];
	const snapshots = all ? all.filter((s) => tags.every((t) => s.tags.includes(t))) : null;
	const runs = tab === 'overview' ? listRuns(30).map(runView) : [];
	// "the last backup" is the newest file run wherever it sits in the history, never the window
	const lastFiles = tab === 'overview' ? lastRun('files') : undefined;
	return {
		installed: status?.installed === true,
		version: status?.version ?? null,
		repo: repo && { ...describeRepo(repo), passwordless: repo.password === '' },
		plan: planView(plan),
		databases,
		selection: filesSelection(plan),
		nextRuns: upcoming(plan.cron, tab === 'plan' ? 2 : 1),
		nextCheck: tab === 'plan' && plan.checkCron ? (upcoming(plan.checkCron, 1)[0] ?? null) : null,
		runs: tab === 'overview' ? runs : [],
		lastFiles: lastFiles ? runView(lastFiles) : null,
		runsClearable: tab === 'overview' ? countClearableRuns() : 0,
		snapshotFilter: filter,
		stats: stats
			? {
					size: stats.totalSize,
					snapshots: stats.snapshotsCount,
					at: new Date(statsCache.peek()?.at ?? Date.now()).toISOString()
				}
			: null,
		snapshots: snapshots
			? snapshots
					.map((s) => ({
						id: s.id,
						shortId: s.shortId,
						time: s.time,
						hostname: s.hostname,
						paths: s.paths,
						tags: s.tags,
						bytes: s.summary?.totalBytesProcessed ?? null
					}))
					.sort((a, b) => b.time.localeCompare(a.time))
			: null,
		// not from the run window: a restore stays listed until its directory is deleted
		restores: tab === 'snapshots' ? listRestores().map(runView) : []
	};
}

/** What the panel home flags about backups; empty when everything is fine or nothing is set up. */
export function backupAttention(now = new Date()): BackupIssue[] {
	const last = lastRun('files');
	return backupIssues({
		enabled: getPlan().enabled,
		hasRepo: getRepo() !== null,
		last: last ? { status: last.status, startedAt: last.startedAt } : null,
		now
	});
}
