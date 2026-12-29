// Retention over whole backups. restic applies a policy to each group of snapshots with the same
// host and tags: the files, each database, each Docker source and the list of parts are groups of
// their own, and a day's kept database could belong to another backup than the day's kept files.
// Here the policy is applied to the backups as sets (all their parts kept or all forgotten), the
// way restic applies it to one group; snapshots no backup of this panel names are grouped by their
// tags as restic does.
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import {
	isOriginTag,
	LISTED_TAG,
	MANIFEST_TAG,
	PARTIAL_TAG,
	STACK_TAG_PREFIX,
	scopeTag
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
 * A policy that keeps nothing keeps everything (restic refuses it).
 */
export function keptByPolicy<T extends { time: string }>(
	items: readonly T[],
	policy: ResticPolicy
): Set<T> {
	if (Object.values(policy).every((n) => n <= 0)) return new Set(items);
	const newest = [...items].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
	const keep = new Set<T>();
	if (policy.keepLast > 0) for (const x of newest.slice(0, policy.keepLast)) keep.add(x);
	for (const [key, bucket] of BUCKETS) {
		let count = policy[key];
		if (count <= 0) continue;
		let last: number | null = null;
		for (const x of newest) {
			const value = bucket(new Date(x.time));
			if (value === last) continue;
			if (count-- <= 0) break;
			keep.add(x);
			last = value;
		}
	}
	return keep;
}

/**
 * What the policy keeps of the backups of one series: what it keeps of all of them by their time
 * alone, and what it would keep if only those known to be whole were there (`rank` 0; 1 is one
 * whose outcome is not known, 2 one with warnings or missing parts). The first half holds the new
 * ones whatever they ended with: whole ones used to go before newer ones with a warning, and where
 * every night has a warning each new backup was let go as soon as it was made. The second half
 * keeps the last whole ones from leaving the window there. At most twice what the policy names
 * stays.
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

/** How far back the policy looks, in days. */
const reachOf = (p: ResticPolicy): number =>
	Math.max(
		p.keepHourly / 24,
		p.keepDaily,
		p.keepWeekly * 7,
		p.keepMonthly * 31,
		p.keepYearly * 366
	);
/**
 * Whether the backups no list tells the parts of may go. Which files and which databases belong
 * together is a guess there, so nothing of them is thinned: they go all at once, when the policy would
 * hold none of them by its periods any more and as many whole backups came after them as it wants to
 * see at the least (one, whatever it says). `whole`: the times of the backups known to be whole.
 */
export function oldBackupsDue(
	old: readonly { time: string }[],
	whole: readonly string[],
	policy: ResticPolicy,
	now = Date.now()
): boolean {
	if (Object.values(policy).every((n) => n <= 0)) return false;
	const newest = Math.max(...old.map((s) => Date.parse(s.time)));
	const later = whole.filter((t) => Date.parse(t) > newest && !isAhead(t, now)).length;
	return now - newest > reachOf(policy) * 86_400_000 && later >= Math.max(1, policy.keepLast);
}

/** Clocks differ by moments; a date further ahead than this is a clock that was wrong. */
const AHEAD_MS = 10 * 60_000;
export const isAhead = (time: string, now = Date.now()): boolean =>
	Date.parse(time) > now + AHEAD_MS;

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
 * identity of the server and of the backup are none). The
 * file snapshot of one stack's backup made before 1.49.0 has no `stack:` mark: the stack's folder
 * among its paths names it.
 */
export const seriesOf = (tags: readonly string[], paths: readonly string[] = []): string => {
	const marks = tags.filter((t) => t !== LISTED_TAG && !isOriginTag(t));
	if (marks.includes(PARTIAL_TAG) && !marks.some((t) => t.startsWith(STACK_TAG_PREFIX))) {
		const folder = paths.map((p) => /\/stacks\/([^/]+)$/.exec(p)?.[1]).find(Boolean);
		if (folder) marks.push(scopeTag(folder));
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
	keep: ReadonlySet<string> = new Set(),
	now = Date.now()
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
	// Made while the clock was ahead: as the newest of all they took every place the policy has, and
	// each true backup after them went as soon as it was made. They wait until their day has come.
	for (const [set, e] of sets) if (isAhead(e.time, now)) sets.delete(set);
	const forget: ResticSnapshot[] = [];
	const series = new Map<string, Entry[]>();
	for (const e of sets.values()) series.set(e.series, [...(series.get(e.series) ?? []), e]);
	for (const list of series.values()) {
		// A backup that did not end makes room as soon as a later one that did is there: it is not
		// weighed against the others, where it would take the place of a day, week or month; those
		// after the last one that ended are counted among themselves.
		const ended = list.filter((e) => !e.failed);
		const newest = ended.reduce((t, e) => (e.time > t ? e.time : t), '');
		const kept = keptBackups(ended, policy);
		const cutLately = list.filter((e) => e.failed && e.time >= newest);
		for (const e of keptByPolicy(cutLately, policy)) kept.add(e);
		for (const e of list) if (!kept.has(e)) forget.push(...e.ids);
	}
	for (const all of loose.values()) {
		const list = all.filter((s) => !isAhead(s.time, now));
		const kept = keptByPolicy(list, policy);
		for (const s of list) if (!kept.has(s)) forget.push(s);
	}
	return partsFirst(forget);
}
/** The order a run cut short leaves nothing in that is not known as a part of a backup. */
export function partsFirst(list: readonly ResticSnapshot[]): string[] {
	const rank = (s: ResticSnapshot) =>
		s.tags.includes('files') ? 2 : s.tags.includes(MANIFEST_TAG) ? 1 : 0;
	return [...list].sort((x, y) => rank(x) - rank(y)).map((s) => s.id);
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
