import { describe, expect, it } from 'vitest';
import { hostname } from 'node:os';
import { keptByPolicy, manifestOf, retentionForget, type SetOf } from './backup-retention.js';
import type { ResticPolicy, ResticSnapshot } from '#lib/shared/agent/ops.js';

const none: ResticPolicy = {
	keepLast: 0,
	keepHourly: 0,
	keepDaily: 0,
	keepWeekly: 0,
	keepMonthly: 0,
	keepYearly: 0
};
const at = (time: string) => ({ time: new Date(time).toISOString() });

describe('the policy over a series', () => {
	it('keeps as restic does: the last ones, then the newest of each period', () => {
		const items = [
			at('2026-12-21T10:00'),
			at('2026-12-21T08:00'),
			at('2026-12-20T09:00'),
			at('2026-12-19T09:00'),
			at('2026-12-01T09:00'),
			at('2026-11-15T09:00')
		];
		const kept = keptByPolicy(items, { ...none, keepLast: 1, keepDaily: 2, keepMonthly: 2 });
		// last: 21 10:00; daily: 21 10:00, 20; monthly: December (21 10:00), November
		expect(items.filter((i) => kept.has(i)).map((i) => i.time.slice(5, 10))).toEqual([
			'12-21',
			'12-20',
			'11-15'
		]);
	});
	it('counts weeks as ISO weeks, across the turn of the year', () => {
		// Monday 28 Dec 2026 and Sunday 3 Jan 2027 are in ISO week 53 of 2026
		const items = [at('2027-01-03T12:00'), at('2026-12-28T12:00'), at('2026-12-27T12:00')];
		const kept = keptByPolicy(items, { ...none, keepWeekly: 2 });
		expect(items.filter((i) => kept.has(i))).toEqual([items[0], items[2]]);
	});
	// review: a backup with warnings stood for its day, and the whole one of that day went
	it('keeps a whole backup of a period before a newer one with warnings', () => {
		const items = [
			{ ...at('2026-12-21T10:00'), healthy: false },
			{ ...at('2026-12-21T03:00'), healthy: true },
			{ ...at('2026-12-20T10:00'), healthy: false }
		];
		const kept = keptByPolicy(items, { ...none, keepDaily: 2 });
		// the 21st: the whole one; the 20th has only the one with warnings, so it stands for its day
		expect(items.filter((i) => kept.has(i))).toEqual([items[1], items[2]]);
		const last = keptByPolicy(items, { ...none, keepLast: 1 });
		expect([...last]).toEqual([items[1]]);
	});
	it('keeps everything under a policy that keeps nothing', () => {
		const items = [at('2026-12-21T10:00'), at('2026-12-20T10:00')];
		expect(keptByPolicy(items, none).size).toBe(2);
	});
});

describe('whole backups', () => {
	const snap = (id: string, time: string, tags: string[], paths = ['/srv']): ResticSnapshot => ({
		id: id.padEnd(64, '0'),
		shortId: id.slice(0, 8),
		time: new Date(time).toISOString(),
		hostname: hostname(),
		paths,
		tags,
		summary: null
	});
	// review: restic kept the newest snapshot of each tag group; a backup whose database failed left
	// the files of one backup and the database of another as the day's keepers
	it('keeps or lets go of all the parts of a backup together', () => {
		const a = [
			snap('a1', '2026-12-20T03:00', ['files']),
			snap('a2', '2026-12-20T03:01', ['db', 'db:shop']),
			snap('a3', '2026-12-20T03:02', ['manifest'], ['/atc-backup-manifest-a1000000.json'])
		];
		// the next backup has no database part
		const b = [snap('b1', '2026-12-21T03:00', ['files'])];
		const sets = new Map([...a.map((s) => [s.id, 'A'] as const), [b[0].id, 'B'] as const]);
		const setOf: SetOf = (s) => {
			const set = sets.get(s.id);
			return set
				? { set, series: 'files', time: set === 'A' ? a[0].time : b[0].time, healthy: true }
				: null;
		};
		const forget = retentionForget([...a, ...b], hostname(), setOf, { ...none, keepLast: 1 });
		// review: a run cut between two calls leaves the file snapshot, so the rest is still a backup
		expect(forget).toEqual([a[1].id, a[2].id, a[0].id]);
	});
	it('groups what no backup names by its tags, and leaves other servers alone', () => {
		const other = { ...snap('c1', '2026-12-19T03:00', ['files']), hostname: 'elsewhere' };
		const loose = [
			snap('d1', '2026-12-21T03:00', ['files']),
			snap('d2', '2026-12-20T03:00', ['files']),
			snap('d3', '2026-12-20T03:00', ['db', 'db:shop'])
		];
		const forget = retentionForget([other, ...loose], hostname(), () => null, {
			...none,
			keepLast: 1
		});
		expect(forget).toEqual([loose[1].id]);
	});
	it('reads the backup a list of parts belongs to from its file name', () => {
		expect(
			manifestOf({ tags: ['manifest'], paths: ['/atc-backup-manifest-0123abcd4567ef89.json'] })
		).toBe('0123abcd4567ef89');
		expect(
			manifestOf({ tags: ['files'], paths: ['/atc-backup-manifest-0123abcd.json'] })
		).toBeNull();
	});
});
