// Read side of the Backups page: one loader per tab that turns the backup service into the plain
// view models the components render, plus the attention check the panel home shows.
import { depotExcludes } from '#lib/server/depot/store.js';
import { isBusy } from '#lib/server/platform/busy.js';
import { errText } from '#lib/server/platform/error-text.js';
import {
	listBytes,
	ListTooLong,
	onSnapshotPressure,
	releaseList,
	SNAPSHOT_LIST_MAX_BYTES,
	useList
} from '#lib/server/backup/snapshot-list.js';
import { listDatabaseNames } from '#lib/server/databases/rows.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { remoteDisks } from '#lib/server/host/remote-disks.js';
import { diskMount } from '#lib/remote-disks.js';
import { filesCandidate, wholeBackupOf } from '#lib/server/backup/restore-item.js';
import { partsOfBackup } from '#lib/server/backup/backup-parts.js';
import { defaultAgent } from '#lib/server/backup/restore-context.js';
import { pendingRestore } from '#lib/server/backup/restore-journal.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { getSetting } from '#lib/server/settings.js';
import { liveCopied, pauseChoices } from '#lib/server/backup/backup-pause.js';
import { MANIFEST_TAG, pageOf, pauseChosen, type PauseChosen } from '#lib/backups.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { readGaps } from '#lib/server/backup/backup-gaps.js';
import { otherServers, ownedBy, type OtherServer } from '#lib/server/backup/backup-owner.js';
import { Cached } from '#lib/server/platform/cache.js';
import {
	describeRepo,
	isDefaultRepo,
	getRepo,
	listRepos,
	undeletable,
	type BackupRepo
} from '#lib/server/backup/backup-repos.js';
import { filesSelection } from '#lib/server/backup/backup-selection.js';
import { getPlan, backupHooks } from '#lib/server/backup/backup-plan.js';
import {
	lastBackup,
	listRestores,
	listRuns,
	countClearableRuns,
	filesOfParts
} from '#lib/server/backup/backup-runs.js';
import { lastGoodAt, planStaleHours } from '#lib/server/backup/backup-schedule.js';
import { pulledDumps, listForPage, repoStats } from '#lib/server/backup/backup-snapshots.js';
import { restoredSnapshots } from '#lib/server/backup/restore-folders.js';
import { resticStatus } from '#lib/server/backup/backup-connect.js';
import type { BackupPlan } from '#lib/server/backup/backup-types.js';
import { nextRun, parseCron } from '#lib/server/platform/cron.js';
import { pageReads } from '#lib/server/platform/reads.js';
import {
	backupIssues,
	runSeconds,
	type BackupIssue,
	type BackupTab,
	type PolicyValues,
	type RepoKind,
	type Undeletable,
	type RunStatus,
	snapshotKind,
	type BackupGap,
	type OpenedCopy,
	type SnapshotFilter
} from '#lib/backups.js';

export type PlanView = {
	enabled: boolean;
	cron: string;
	checkCron: string;
	includeData: boolean;
	includeApps: boolean;
	includeSites: boolean;
	includeDatabases: boolean;
	includeDocker: boolean;
	extraPaths: string[];
	exclude: string[];
	policy: PolicyValues;
};
export type RunView = {
	id: number;
	kind: string;
	/** Name of the repository; empty for one that is no longer connected. */
	repo: string;
	trigger: 'schedule' | 'manual';
	status: RunStatus;
	startedAt: string;
	finishedAt: string | null;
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
	/** The copy that was taken out of it already: a restored folder or a backup of the database. */
	opened: OpenedCopy | null;
	/** Docker data: the file snapshot of the same backup, opened to put the data back. */
	whole: { id: string; shortId: string; opened: OpenedCopy | null } | null;
};
export type RepoView = {
	id: string;
	name: string;
	kind: RepoKind;
	/** Mount point of the disk; null on the system disk and off this server. */
	mount: string | null;
	target: string;
	passwordless: boolean;
	undeletable: Undeletable;
	/** The server's own repository; it cannot be disconnected. */
	isDefault: boolean;
	scheduled: boolean;
	/** The newest file backup in it. */
	last: RunView | null;
	/** Size and snapshot count as restic measured them; null when that is unknown. */
	stats: { size: number; snapshots: number; at: string; partial?: boolean } | null;
};
function pauseView(chosen: readonly string[], tab: string): BackupData['pause'] {
	// elsewhere only the window that starts a backup asks, for what will stop
	if (tab !== 'plan' && !chosen.length) return { chosen: [], choices: 0, live: [] };
	const choices = pauseChoices();
	return {
		chosen: pauseChosen(choices, chosen),
		choices: choices.length,
		live: tab === 'plan' ? liveCopied(chosen) : []
	};
}

export type BackupData = {
	installed: boolean;
	/** Why restic could not be asked; it is neither installed nor missing then. */
	unread: string | null;
	version: string | null;
	repos: RepoView[];
	/** Something is still being read from a repository; the page asks again in a moment. */
	pending: boolean;
	plan: PlanView;
	databases: { id: string; name: string }[];
	/** Stacks the Docker part takes; a store app by the name it was installed under. */
	stacks: { name: string; store: string | null }[];
	/** What stops during a backup: the chosen ones, and how many there are to choose from. */
	pause: {
		chosen: PauseChosen[];
		choices: number;
		/** Databases the last backup copied as files while they ran. */
		live: { name: string; kind: 'stack' | 'container'; services: string[] }[];
	};
	/** Plan: how long the last stop was. */
	downtime: { at: string; seconds: number } | null;
	selection: { paths: string[]; exclude: string[] };
	nextRuns: string[];
	nextCheck: string | null;
	runs: RunView[];
	/** The newest file run (overview only); the "last backup" tile. */
	lastFiles: RunView | null;
	/** Snapshots: the repository they are listed from. */
	repoId: string | null;
	/** Snapshots: one page of the list, newest first. */
	snapshots: SnapshotView[] | null;
	/** Snapshots: where the page sits; `total` counts the whole list under the filter, `own` this server's. */
	snapshotPages: { page: number; pages: number; total: number; own: number };
	/** Snapshots: backups in the repository under names that are not this server's. */
	otherHosts: OtherServer[];
	/** Coverage tab: what of this server is in no backup; null when it could not be read. */
	gaps: BackupGap[] | null;
	/** Overview: a restore that was cut short and could not be taken back, with the steps left. */
	pendingRestore: { item: string; steps: string[] } | null;
	/** Snapshots: why there is no list. */
	snapshotsError: string | null;
	restores: RunView[];
	/** Overview: how many records "clear history" removes (the table shows a window of 30). */
	runsClearable: number;
	/** Overview: no copy is kept anywhere but on this server. */
	allHere: boolean;
	/** Repositories elsewhere, when none of them has a recent good backup. */
	awayStale: { name: string; lastGoodAt: string | null }[];
	/** Snapshots: the filter the list is under, so "delete all" removes all it holds. */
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
		includeDocker: plan.includeDocker,
		extraPaths: plan.extraPaths,
		exclude: plan.exclude,
		policy: { ...plan.policy }
	};
}

/** How long the snapshots page waits for the lists of parts it reads out of the repository. */
const WHOLES_WAIT_MS = 5000;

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

function runView(
	row: ReturnType<typeof listRuns>[number],
	names: ReadonlyMap<string, string>
): RunView {
	return {
		id: row.id,
		kind: row.kind,
		repo: names.get(row.repoId ?? '') ?? '',
		trigger: row.trigger,
		status: row.status,
		startedAt: row.startedAt,
		finishedAt: row.finishedAt,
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

const filterTags: Record<SnapshotFilter, string[]> = {
	all: [],
	files: ['files'],
	db: ['db'],
	docker: ['docker']
};

// Both restic reads walk the repository (minutes on a big one), so they live in the cache: every
// finished run, the repository actions and the card's "Yenile" drop them; the TTL only bounds drift
// from changes made outside the panel.
const RESTIC_TTL_MS = 6 * 60 * 60_000;
const byId = <T>(read: (repo: BackupRepo) => Promise<T>) => {
	return async (id: string): Promise<T | null> => {
		const repo = getRepo(id);
		return repo && read(repo);
	};
};
const statsCache = new Cached(
	'restic.stats',
	['backups'],
	RESTIC_TTL_MS,
	byId((repo) => repoStats(repo))
);
/**
 * Whole lists, so only a few repositories' at a time (before: the page holds the list of the one it
 * shows, measured by e2e-real/snapshot-list; a server with many repositories keeps the last ones).
 */
export const SNAPSHOT_LISTS_KEPT = 3;
/**
 * Why a repository's list could not be read, for a while. The page asks again every few seconds while
 * a list is on its way: one that failed later than the page waits began anew each time, and the
 * reason was never seen. "Yenile" and every change of the repositories forget it.
 */
const listFailures = new Cached<{ error: unknown; until: number } | null, [string]>(
	'restic.failures',
	['backups'],
	RESTIC_TTL_MS,
	() => Promise.resolve(null)
);
const FAILURE_KEPT_MS = 60_000;
const readList = async (repo: BackupRepo) => {
	try {
		return await listForPage(repo);
	} catch (error) {
		// too long today is too long in a minute; anything else may mend itself
		const until = Date.now() + (error instanceof ListTooLong ? RESTIC_TTL_MS : FAILURE_KEPT_MS);
		if (!isBusy(error)) listFailures.set({ error, until }, repo.id);
		throw error;
	}
};
/** The error of the last read, while it stands. */
export function listFailure(id: string, now = Date.now()): unknown {
	const f = listFailures.peek(id)?.value;
	return f && f.until > now ? f.error : null;
}
export const snapshotsCache = new Cached(
	'restic.snapshots',
	['backups'],
	RESTIC_TTL_MS,
	byId(readList),
	SNAPSHOT_LISTS_KEPT,
	// together no more than one may take
	{
		bytesOf: (list) => listBytes(list ?? []),
		max: SNAPSHOT_LIST_MAX_BYTES,
		dropped: releaseList
	}
);
onSnapshotPressure(() => snapshotsCache.dropOldest());
/** How long a page waits for a repository before it is shown without its numbers. */
const PAGE_WAIT_MS = 1500;
export function invalidateBackupCaches(): void {
	statsCache.invalidate();
	snapshotsCache.invalidate();
	listFailures.invalidate();
}
backupHooks.finished.push(() => invalidateBackupCaches());

/** Which snapshots have a copy on this server, asked once for the whole list. */
function openedCopies(): (s: { id: string; tags: string[] }) => OpenedCopy | null {
	const files = restoredSnapshots();
	const dumps = pulledDumps();
	return ({ id, tags }) => {
		const kind = snapshotKind(tags);
		if (kind.kind === 'db') {
			const d = dumps.get(id.slice(0, 8))?.find((x) => x.databaseId === kind.id);
			return d ? { path: d.path, at: d.createdAt } : null;
		}
		const r = files.get(id)?.[0];
		return r ? { path: r.log.split('\n')[0] ?? '', at: r.startedAt, run: r.id } : null;
	};
}

/** How many of the listed snapshots are this server's: what "delete all" takes. */
const ownCount = (listed: ResticSnapshot[] | null): number =>
	listed ? listed.filter(ownedBy()).length : 0;

/** What the overview alone shows. */
function overviewPart(tab: BackupTab, names: Map<string, string>) {
	if (tab !== 'overview')
		return {
			runs: [],
			lastFiles: null,
			runsClearable: 0,
			allHere: false,
			awayStale: [],
			pendingRestore: null
		};
	// "the last backup" is the newest whole backup wherever it sits in the history, never the window
	const last = lastBackup();
	return {
		runs: listRuns(30).map((r) => runView(r, names)),
		lastFiles: last ? runView(last, names) : null,
		runsClearable: countClearableRuns(),
		allHere: allBackupsHere(),
		awayStale: staleAway(),
		pendingRestore: pendingRestore()
	};
}

/** What the plan tab shows beside the plan; the other tabs name the next run only. */
function planPart(tab: BackupTab, plan: ReturnType<typeof getPlan>) {
	const shown = tab === 'plan';
	return {
		stacks: shown ? stackNames() : [],
		downtime: (shown && getSetting('backup_downtime')) || null,
		nextRuns: upcoming(plan.cron, shown ? 2 : 1),
		nextCheck: shown && plan.checkCron ? (upcoming(plan.checkCron, 1)[0] ?? null) : null
	};
}

/** Loads only what the tab shows. */
export async function loadBackups(
	tab: BackupTab,
	filter: SnapshotFilter = 'all',
	wantedRepo?: string,
	wantedPage = 1
): Promise<BackupData> {
	// the plan tab shows nothing of restic itself
	const reads = pageReads('backups');
	const status =
		tab === 'plan' || tab === 'coverage' || tab === 'service'
			? null
			: await reads.or(resticStatus(), null, 'restic.status');
	const installed = status?.installed === true;
	const repos = listRepos();
	const names = new Map(repos.map((r) => [r.id, r.name]));
	const plan = getPlan();
	const measured = tab === 'overview' || tab === 'repository';
	const current = repos.find((r) => r.id === wantedRepo) ?? repos[0];
	let pending = false;
	// a repository that cannot be read shows no numbers; one that is slow shows them later
	const read = async <T>(
		cache: Cached<T, [string]>,
		id: string,
		failed: (why: string) => void = () => undefined
	) => {
		const hit = await cache.within(PAGE_WAIT_MS, id).catch((e: unknown) => {
			failed(errText(e));
			return undefined;
		});
		if (hit === null) pending = true;
		return hit ?? null;
	};
	const views = await Promise.all(
		repos.map(async ({ id, name, scheduled, spec }): Promise<RepoView> => {
			const stats = installed && measured ? await read(statsCache, id) : null;
			const last = measured ? lastBackup(undefined, id) : undefined;
			return {
				id,
				name,
				scheduled,
				...describeRepo(spec),
				mount: spec.kind === 'local' ? (spec.mount ?? null) : null,
				passwordless: spec.password === '',
				undeletable: undeletable(spec),
				isDefault: isDefaultRepo(spec),
				last: last ? runView(last, names) : null,
				stats: stats?.value
					? {
							size: stats.value.totalSize,
							snapshots: stats.value.snapshotsCount,
							...(stats.value.incomplete ? { partial: true } : {}),
							at: new Date(stats.at).toISOString()
						}
					: null
			};
		})
	);
	// one cached list for every filter; the tags are on the rows
	// before: a list too long to show was called one that could not be read
	let snapshotsError: string | null = null;
	const failure = tab === 'snapshots' && current ? listFailure(current.id) : null;
	if (failure) snapshotsError = errText(failure);
	const all =
		tab === 'snapshots' && installed && current && !failure
			? await read(snapshotsCache, current.id, (why) => (snapshotsError = why))
			: null;
	// until the page is made and the reads it no longer waits for are over
	const listDone = useList(all?.value);
	const tags = filterTags[filter];
	// the list of a backup's parts is not a copy of anything
	const listed =
		all?.value?.filter(
			(s) => !s.tags.includes(MANIFEST_TAG) && tags.every((t) => s.tags.includes(t))
		) ?? null;
	// before: the page showed up to 200 of each path, in one answer; now a page of the whole list
	const { rows, page, pages, total } = pageOf(listed ?? [], wantedPage);
	const snapshots = listed ? rows : null;
	const openedOf = snapshots ? openedCopies() : () => null;
	// what the panel recorded of each Docker copy's backup, in one query for the whole list
	const filesOf = filesOfParts(
		current?.id ?? '',
		(snapshots ?? []).filter((s) => snapshotKind(s.tags).kind === 'docker').map((s) => s.id)
	);
	// the parts of a backup as a restore reads them (the panel's record, else the backup's own
	// list): the copy offered here is the one a restore puts back
	const partsMemo = new Map<string, Promise<Set<string> | null>>();
	// once the page has answered, the reads still waiting for their turn are dropped; those running
	// end and fill the cache for the next look
	const answered = new AbortController();
	const partsFor = (filesId: string): Promise<Set<string> | null> => {
		const known = partsMemo.get(filesId);
		if (known) return known;
		const found = partsOfBackup(all?.value ?? [], filesId, {
			db: getDb(),
			restic: defaultAgent,
			a: defaultAgent,
			repo: current ?? null,
			signal: answered.signal
		});
		partsMemo.set(filesId, found);
		return found;
	};
	const wholeOf = async (s: ResticSnapshot): Promise<SnapshotView['whole']> => {
		if (snapshotKind(s.tags).kind !== 'docker') return null;
		const every = all?.value ?? [];
		const candidate = filesCandidate(every, s, filesOf.get(s.id) ?? null);
		if (!candidate) return null;
		// a list that could not be read: no restore through it, so none offered
		const parts = await partsFor(candidate.id).then(
			(p) => ({ p }),
			() => null
		);
		const files = parts ? wholeBackupOf(every, s, candidate, parts.p) : null;
		return files ? { id: files.id, shortId: files.shortId, opened: openedOf(files) } : null;
	};
	// before: a repository without this panel's records has a list to read for every backup; the
	// page waits a few seconds at most, and the lists still being read are there at the next look
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), WHOLES_WAIT_MS)));
	const reading = (snapshots ?? []).map((s) => ({ id: s.id, whole: wholeOf(s) }));
	void Promise.allSettled(reading.map((r) => r.whole)).then(listDone);
	const wholes = new Map(
		await Promise.all(
			reading.map(async (r) => [r.id, await Promise.race([r.whole, late])] as const)
		)
	);
	clearTimeout(timer);
	answered.abort();
	const gaps = tab === 'coverage' ? await reads.or(readGaps(), null, 'backup.gaps') : null;
	return {
		installed,
		gaps,
		unread: reads.error,
		version: status?.version ?? null,
		repos: views,
		pending,
		plan: planView(plan),
		databases: listDatabaseNames(),
		...planPart(tab, plan),
		...overviewPart(tab, names),
		pause: pauseView(plan.pause, tab),
		selection: filesSelection(plan, repos, [], depotExcludes()),
		snapshotFilter: filter,
		snapshotPages: { page, pages, total, own: ownCount(listed) },
		otherHosts: all?.value ? otherServers(all.value) : [],
		snapshotsError,
		repoId: current?.id ?? null,
		snapshots: snapshots
			? snapshots
					.map((s) => ({
						id: s.id,
						shortId: s.shortId,
						time: s.time,
						hostname: s.hostname,
						paths: s.paths,
						tags: s.tags,
						bytes: s.summary?.totalBytesProcessed ?? null,
						opened: openedOf(s),
						whole: wholes.get(s.id) ?? null
					}))
					.sort((a, b) => b.time.localeCompare(a.time))
			: null,
		// not from the run window: a restore stays listed until its directory is deleted
		restores: tab === 'snapshots' ? listRestores().map((r) => runView(r, names)) : []
	};
}

/**
 * What the panel home flags about backups; empty when everything is fine or nothing is set up.
 * Every repository counts for itself: a good copy on one disk does not hide a failed one elsewhere.
 */
export function backupAttention(now = new Date()): BackupIssue[] {
	const { enabled } = getPlan();
	const late = planStaleHours();
	const issues = listRepos().flatMap((repo) => {
		const last = lastBackup(undefined, repo.id);
		return backupIssues({
			enabled: enabled && repo.scheduled,
			hasRepo: true,
			last: last ? { status: last.status, startedAt: last.startedAt } : null,
			now,
			staleHours: late
		});
	});
	for (const worst of ['failed', 'partial'] as const) if (issues.includes(worst)) return [worst];
	if (listRepos().some((r) => undeletable(r.spec) === 'lost')) return ['deletable'];
	return issues.slice(0, 1);
}

/**
 * Every copy is on this server: what takes the server takes the backups with it. A repository in a
 * folder of a connected remote disk is somewhere else.
 */
export function allBackupsHere(db: Db = getDb()): boolean {
	const repos = listRepos(db);
	return repos.length > 0 && awayRepos(db, repos).length === 0;
}

function awayRepos(db: Db, repos = listRepos(db)): BackupRepo[] {
	const away = remoteDisks(db).map((d) => `${diskMount(d.name)}/`);
	return repos.filter(
		({ spec }) => spec.kind !== 'local' || away.some((mount) => `${spec.path}/`.startsWith(mount))
	);
}

/**
 * The repositories elsewhere, when none of them has a good backup of the last days: one that was
 * taken out of the scheduled backups, or one the backups to which fail, is no second copy, and the
 * nightly backups go to this server alone (before: the warning looked only at whether
 * such a repository was connected). Empty when one of them is up to date or there is none; a
 * repository just connected has the same time for its first backup.
 */
export function staleAway(
	db: Db = getDb(),
	now = new Date()
): { name: string; lastGoodAt: string | null }[] {
	const window = planStaleHours(db) * 3_600_000;
	const away = awayRepos(db).map((r) => ({
		name: r.name,
		lastGoodAt: lastGoodAt(r.id, db),
		since: r.createdAt
	}));
	const fresh = (at: string | null) => at !== null && now.getTime() - Date.parse(at) < window;
	if (away.some((r) => fresh(r.lastGoodAt) || fresh(r.since))) return [];
	return away.map(({ name, lastGoodAt: at }) => ({ name, lastGoodAt: at }));
}

function stackNames(db: Db = getDb()): BackupData['stacks'] {
	const store = new Map(
		db
			.select({ stack: storeInstall.stack, name: storeInstall.name })
			.from(storeInstall)
			.all()
			.map((r) => [r.stack, r.name])
	);
	return listStacks(db).map((s) => ({ name: s.name, store: store.get(s.name) ?? null }));
}
