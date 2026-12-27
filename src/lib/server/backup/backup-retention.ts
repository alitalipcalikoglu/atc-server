// Retention over whole backups. restic applies a policy to each group of snapshots with the same
// host and tags: the files, each database, each Docker source and the list of parts are groups of
// their own, and a day's kept database could belong to another backup than the day's kept files.
// Here the policy is applied to the backups as sets (all their parts kept or all forgotten), the
// way restic applies it to one group; snapshots no backup of this panel names are grouped by their
// tags as restic does.
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { MANIFEST_TAG } from '#lib/backup-manifest.js';
import {
	LISTED_TAG,
	PARTIAL_TAG,
	SERVER_TAG_PREFIX,
	STACK_TAG_PREFIX,
	stackTag
} from '#lib/backups.js';

/** ISO 8601 week, as restic's `time.ISOWeek`: the year and week of the Thursday of that week. */
function isoWeek(d: Date): number {
	const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
	t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
	const days = Math.round((t.getTime() - new Date(t.getFullYear(), 0, 1).getTime()) / 86_400_000);
	return t.getFullYear() * 100 + 1 + Math.floor(days / 7);
}

/** restic's buckets, in its order; each a number that changes when the period does. */
const BUCKETS: readonly [keyof ResticPolicy, (d: Date) => number][] = [
	[
		'keepHourly',
		(d) =>
			d.getFullYear() * 1_000_000 + (d.getMonth() + 1) * 10_000 + d.getDate() * 100 + d.getHours()
	],
	['keepDaily', (d) => d.getFullYear() * 10_000 + (d.getMonth() + 1) * 100 + d.getDate()],
	['keepWeekly', isoWeek],
	['keepMonthly', (d) => d.getFullYear() * 100 + d.getMonth() + 1],
	['keepYearly', (d) => d.getFullYear()]
];

/**
 * What the policy keeps of `items`, as restic decides it for one group: newest first, the last
 * `keepLast`, then for each period the newest of each of the last `keep…` periods that have one.
 * A policy that keeps nothing keeps everything (restic refuses it). Unlike restic, the better
 * backup stands for a period, or among the last ones: `rank` 0 a whole one, 1 one whose outcome is
 * not known (another server's list from before 1.48.0), 2 one with warnings or missing parts. An
 * older whole backup is never let go for a newer, worse one.
 */
export function keptByPolicy<T extends { time: string; rank?: number }>(
	items: readonly T[],
	policy: ResticPolicy
): Set<T> {
	if (Object.values(policy).every((n) => n <= 0)) return new Set(items);
	const newest = [...items].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
	const rank = (x: T) => x.rank ?? 0;
	// the best first, the newest first among equals (the sort is stable)
	const best = (list: readonly T[]) => [...list].sort((a, b) => rank(a) - rank(b));
	const keep = new Set<T>();
	if (policy.keepLast > 0) for (const x of best(newest).slice(0, policy.keepLast)) keep.add(x);
	for (const [key, bucket] of BUCKETS) {
		let count = policy[key];
		if (count <= 0) continue;
		// the periods newest first, each with the backups in it (the times are sorted, so a period's
		// backups follow each other)
		const periods: T[][] = [];
		let last: number | null = null;
		for (const x of newest) {
			const value = bucket(new Date(x.time));
			if (value !== last) periods.push([]);
			periods[periods.length - 1].push(x);
			last = value;
		}
		for (const period of periods) {
			if (count-- <= 0) break;
			keep.add(best(period)[0]);
		}
	}
	return keep;
}

/**
 * What the policy keeps of whole backups (the sets of one series): what it keeps of all of them,
 * and what it would keep if only those known to be whole were there. On a server where every
 * night ends with a warning (a database that can only be copied while it runs, a file that cannot
 * be read) no backup is whole any more: without the second half the last whole ones would leave
 * the window, and without retention at all, as it was, nothing was ever let go and the repository
 * grew until the disk was full. At most twice what the policy names stays.
 */
export function keptBackups<T extends { time: string; rank?: number }>(
	items: readonly T[],
	policy: ResticPolicy
): Set<T> {
	const kept = keptByPolicy(items, policy);
	const whole = items.filter((x) => (x.rank ?? 0) === 0);
	if (whole.length < items.length) for (const x of keptByPolicy(whole, policy)) kept.add(x);
	return kept;
}

/** The backup a snapshot belongs to; null for one no backup is known to have. */
export type SetOf = (snapshot: ResticSnapshot) => {
	set: string;
	series: string;
	time: string;
	rank: number;
	/** It did not end (stopped, cut by the end of the panel, broken): no backup to count on. */
	failed?: boolean;
} | null;

/**
 * A whole backup's series: one stack, or the whole server, whatever marks the snapshot has (the
 * identity of the server is none: the backups from before it had one go on in the same series). The
 * file snapshot of one stack's backup made before 1.49.0 has no `stack:` mark: the stack's folder
 * among its paths names it.
 */
export const seriesOf = (tags: readonly string[], paths: readonly string[] = []): string => {
	const marks = tags.filter((t) => t !== LISTED_TAG && !t.startsWith(SERVER_TAG_PREFIX));
	if (marks.includes(PARTIAL_TAG) && !marks.some((t) => t.startsWith(STACK_TAG_PREFIX))) {
		const folder = paths.map((p) => /\/stacks\/([^/]+)$/.exec(p)?.[1]).find(Boolean);
		if (folder) marks.push(stackTag(folder));
	}
	return marks.sort().join(',');
};

/**
 * The snapshots of `host` the policy lets go: every part of a backup it does not keep, and of the
 * snapshots no backup names, those restic would let go of their tag group. In the order they are
 * best let go in: the parts first, then the lists, the file snapshots last. A run cut short leaves
 * each backup it let go of in part with its file snapshot, so the next one still knows it as a
 * backup and lets go of the rest.
 */
export function retentionForget(
	snapshots: readonly ResticSnapshot[],
	host: string,
	setOf: SetOf,
	policy: ResticPolicy,
	/** Snapshots never let go here (a backup whose parts are not known for sure). */
	keep: ReadonlySet<string> = new Set()
): string[] {
	type Entry = {
		series: string;
		time: string;
		rank: number;
		failed?: boolean;
		ids: ResticSnapshot[];
	};
	const sets = new Map<string, Entry>();
	const loose = new Map<string, ResticSnapshot[]>();
	for (const s of snapshots) {
		if (s.hostname !== host || keep.has(s.id)) continue;
		const of = setOf(s);
		if (of) {
			const entry = sets.get(of.set) ?? { ...of, ids: [] };
			entry.ids.push(s);
			sets.set(of.set, entry);
		} else {
			const key = seriesOf(s.tags, s.paths);
			loose.set(key, [...(loose.get(key) ?? []), s]);
		}
	}
	const forget: ResticSnapshot[] = [];
	const series = new Map<string, Entry[]>();
	for (const e of sets.values()) series.set(e.series, [...(series.get(e.series) ?? []), e]);
	for (const list of series.values()) {
		// A backup that did not end makes room as soon as a later one that did is there: it is not
		// weighed against the others, where it would take the place of a day, week or month.
		const ended = list.filter((e) => !e.failed);
		const newest = ended.reduce((t, e) => (e.time > t ? e.time : t), '');
		const cut = list.filter((e) => e.failed && e.time < newest);
		const weighed = list.filter((e) => !cut.includes(e));
		const kept = keptBackups(weighed, policy);
		for (const e of list) if (!kept.has(e)) forget.push(...e.ids);
	}
	for (const list of loose.values()) {
		const kept = keptByPolicy(list, policy);
		for (const s of list) if (!kept.has(s)) forget.push(s);
	}
	const rank = (s: ResticSnapshot) =>
		s.tags.includes('files') ? 2 : s.tags.includes(MANIFEST_TAG) ? 1 : 0;
	return forget.sort((x, y) => rank(x) - rank(y)).map((s) => s.id);
}

/** The list of parts a snapshot holds, by the short id of its file snapshot; null for another. */
export function manifestOf(s: Pick<ResticSnapshot, 'tags' | 'paths'>): string | null {
	if (!s.tags.includes(MANIFEST_TAG)) return null;
	for (const p of s.paths) {
		const m = /^\/atc-backup-manifest-([0-9a-f]{8,64})\.json$/.exec(p);
		if (m) return m[1];
	}
	return null;
}
