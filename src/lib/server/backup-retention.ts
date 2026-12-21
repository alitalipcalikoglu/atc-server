// Retention over whole backups. restic applies a policy to each group of snapshots with the same
// host and tags: the files, each database, each Docker source and the list of parts are groups of
// their own, and a day's kept database could belong to another backup than the day's kept files.
// Here the policy is applied to the backups as sets (all their parts kept or all forgotten), the
// way restic applies it to one group; snapshots no backup of this panel names are grouped by their
// tags as restic does.
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { MANIFEST_TAG } from '#lib/backup-manifest.js';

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
	const counts: Record<string, number> = { ...policy };
	if (Object.values(counts).every((n) => n <= 0)) return new Set(items);
	const last: Record<string, number | null> = {};
	const keep = new Set<T>();
	const newest = [...items].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
	for (const item of newest) {
		const d = new Date(item.time);
		let kept = false;
		if (counts.keepLast > 0) {
			counts.keepLast--;
			kept = true;
		}
		for (const [key, bucket] of BUCKETS) {
			if (counts[key] <= 0) continue;
			const value = bucket(d);
			if (value === last[key]) continue;
			last[key] = value;
			counts[key]--;
			kept = true;
		}
		if (kept) keep.add(item);
	}
	return keep;
}

/** The backup a snapshot belongs to, as this panel recorded it; null for one it did not. */
export type SetOf = (
	snapshot: ResticSnapshot
) => { set: string; series: string; time: string } | null;

/**
 * The snapshots of `host` the policy lets go: every part of a backup it does not keep, and of the
 * snapshots no backup names, those restic would let go of their tag group.
 */
export function retentionForget(
	snapshots: readonly ResticSnapshot[],
	host: string,
	setOf: SetOf,
	policy: ResticPolicy
): string[] {
	const sets = new Map<string, { series: string; time: string; ids: string[] }>();
	const loose = new Map<string, ResticSnapshot[]>();
	for (const s of snapshots) {
		if (s.hostname !== host) continue;
		const of = setOf(s);
		if (of) {
			const entry = sets.get(of.set) ?? { series: of.series, time: of.time, ids: [] };
			entry.ids.push(s.id);
			sets.set(of.set, entry);
		} else {
			const key = [...s.tags].sort().join(',');
			loose.set(key, [...(loose.get(key) ?? []), s]);
		}
	}
	const forget: string[] = [];
	const series = new Map<string, { time: string; ids: string[] }[]>();
	for (const e of sets.values()) series.set(e.series, [...(series.get(e.series) ?? []), e]);
	for (const list of series.values()) {
		const kept = keptByPolicy(list, policy);
		for (const e of list) if (!kept.has(e)) forget.push(...e.ids);
	}
	for (const list of loose.values()) {
		const kept = keptByPolicy(list, policy);
		for (const s of list) if (!kept.has(s)) forget.push(s.id);
	}
	return forget;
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
