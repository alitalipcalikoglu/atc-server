import { describe, expect, it } from 'vitest';
import { hostname } from 'node:os';
import {
	keptBackups,
	keptByPolicy,
	manifestOf,
	oldBackupsDue,
	retentionForget,
	seriesOf,
	type SetOf
} from './backup-retention.js';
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
	// regression: a backup with warnings stood for its day, and the whole one of that day went; then
	// the other way round, the new one went as soon as it was made
	it('keeps the whole backup of a period and the newer one with warnings', () => {
		const items = [
			{ ...at('2026-12-21T10:00'), rank: 2 },
			{ ...at('2026-12-21T03:00'), rank: 0 },
			{ ...at('2026-12-20T10:00'), rank: 2 }
		];
		expect(keptBackups(items, { ...none, keepDaily: 2 })).toEqual(new Set(items));
		const last = keptBackups(items, { ...none, keepLast: 1 });
		expect(last).toEqual(new Set([items[0], items[1]]));
	});
	// regression: a backup whose outcome was not known (read from another server's list) counted as
	// whole, and could push out an older one known to be whole
	it('keeps a backup known to be whole beside one whose outcome is not known', () => {
		const items = [
			{ ...at('2026-12-21T10:00'), rank: 1 },
			{ ...at('2026-12-21T03:00'), rank: 0 }
		];
		expect(keptBackups(items, { ...none, keepDaily: 1 })).toEqual(new Set(items));
	});
	it('keeps everything under a policy that keeps nothing', () => {
		const items = [at('2026-12-21T10:00'), at('2026-12-20T10:00')];
		expect(keptByPolicy(items, none).size).toBe(2);
	});
});

// regression: after a backup with warnings retention did not run at all; where every night
// has a warning nothing was let go and the repository grew until the disk was full
describe('retention where no backup is whole any more', () => {
	const policy = { ...none, keepDaily: 7 };
	const day = (n: number, rank: number) => ({
		time: new Date(Date.UTC(2026, 11, 1 + n, 3)).toISOString(),
		rank
	});

	it('lets go of the old ones and keeps the last whole backups', () => {
		// ten whole nights, then thirty with a warning
		const list = [
			...Array.from({ length: 10 }, (_, n) => day(n, 0)),
			...Array.from({ length: 30 }, (_, n) => day(10 + n, 2))
		];
		const kept = keptBackups(list, policy);
		// the last seven nights, and the last seven whole ones: no more, however long it goes on
		expect(kept.size).toBe(14);
		expect(list.slice(3, 10).every((x) => kept.has(x))).toBe(true);
		expect(list.slice(33).every((x) => kept.has(x))).toBe(true);
		expect(list.slice(0, 3).some((x) => kept.has(x))).toBe(false);
		expect(list.slice(10, 33).some((x) => kept.has(x))).toBe(false);
	});

	// regression: with "the last three" every backup after the tenth night was let go at once
	it.each([
		{ ...none, keepLast: 3 },
		{ ...none, keepLast: 7, keepWeekly: 4, keepMonthly: 6 },
		{ ...none, keepWeekly: 2 }
	])('keeps the new backup of every night, whatever it ended with', (rule) => {
		let there: ReturnType<typeof day>[] = [];
		for (let n = 0; n < 40; n++) {
			const made = day(n, n < 10 ? 0 : 2);
			const kept = keptBackups([...there, made], rule);
			expect(kept.has(made)).toBe(true);
			there = [...there, made].filter((x) => kept.has(x));
		}
		const last = day(39 - rule.keepLast + 1, 2).time;
		if (rule.keepLast) expect(there.filter((x) => x.time >= last)).toHaveLength(rule.keepLast);
	});

	it('is the policy as it was where every backup is whole', () => {
		const list = Array.from({ length: 20 }, (_, n) => day(n, 0));
		expect(keptBackups(list, policy)).toEqual(keptByPolicy(list, policy));
		expect(keptBackups(list, policy).size).toBe(7);
	});

	it('keeps the newest whole backup however old it is', () => {
		const list = [day(0, 0), ...Array.from({ length: 60 }, (_, n) => day(1 + n, 2))];
		expect(keptBackups(list, policy).has(list[0])).toBe(true);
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
	// regression: restic kept the newest snapshot of each tag group; a backup whose database failed left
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
				? { set, series: 'files', time: set === 'A' ? a[0].time : b[0].time, rank: 0 }
				: null;
		};
		const forget = retentionForget([...a, ...b], hostname(), setOf, { ...none, keepLast: 1 });
		// regression: a run cut between two calls leaves the file snapshot, so the rest is still a backup
		expect(forget).toEqual([a[1].id, a[2].id, a[0].id]);
	});
	// regression: a backup that was stopped, or cut by the end of the panel, stayed in the
	// repository for ever, or took the place of a day in the window
	it('lets a backup that did not end go as soon as a later one that ended is there', () => {
		const cut = [
			snap('c1', '2026-12-21T03:00', ['files']),
			snap('c2', '2026-12-21T03:01', ['db', 'db:shop'])
		];
		const whole = (id: string, time: string) => snap(id, time, ['files']);
		const older = whole('b1', '2026-12-20T03:00');
		const newer = whole('d1', '2026-12-22T03:00');
		const of =
			(failed: Set<string>): SetOf =>
			(s) => ({
				set: s.id[0],
				series: 'files',
				time: s.id[0] === 'c' ? cut[0].time : s.time,
				rank: failed.has(s.id[0]) ? 2 : 0,
				failed: failed.has(s.id[0])
			});
		const policy = { ...none, keepLast: 5 };
		// room for all of them: only the one that did not end goes, parts first
		expect(retentionForget([older, ...cut, newer], hostname(), of(new Set(['c'])), policy)).toEqual(
			[cut[1].id, cut[0].id]
		);
		// the newest there is: it stays until a later one ended, as what was saved of that night
		expect(retentionForget([older, ...cut], hostname(), of(new Set(['c'])), policy)).toEqual([]);
		// a later one that did not end either makes no room
		expect(
			retentionForget([older, ...cut, newer], hostname(), of(new Set(['c', 'd'])), policy)
		).toEqual([]);
	});
	// regression: a clock that had been ahead: its backups counted as the newest, and every true
	// one after them was let go of in the run that made it
	it('counts no backup from the future, and lets none of those go either', () => {
		const now = Date.parse('2026-12-29T03:10:00Z');
		const at = (id: string, time: string) => snap(id, time, ['files']);
		const ahead = [at('f1', '2027-06-01T03:00:00Z'), at('f2', '2027-06-02T03:00:00Z')];
		const old = at('a1', '2026-12-27T03:00:00Z');
		const last = at('a2', '2026-12-28T03:00:00Z');
		const today = at('a3', '2026-12-29T03:09:00Z');
		const list = [...ahead, old, last, today];
		const policy = { ...none, keepLast: 2 };
		const each: SetOf = (s) => ({ set: s.id, series: 'files', time: s.time, rank: 0 });
		for (const of of [each, () => null])
			expect(retentionForget(list, hostname(), of, policy, new Set(), now)).toEqual([old.id]);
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
	// regression: the parts of a backup whose list is lost were guessed by their time and let go
	it('never lets go of the snapshots it is told to keep', () => {
		const lost = [
			snap('e1', '2026-12-19T03:00', ['files']),
			snap('e2', '2026-12-19T03:01', ['db', 'db:shop'])
		];
		const newer = [snap('f1', '2026-12-21T03:00', ['files'])];
		const forget = retentionForget(
			[...lost, ...newer],
			hostname(),
			() => null,
			{ ...none, keepLast: 1 },
			new Set(lost.map((s) => s.id))
		);
		expect(forget).toEqual([]);
	});
	// regression: the file snapshots of two stacks' own backups had the same marks: one series, and the
	// newer backup of one stack let go of the last of the other
	it('keeps the backups of each stack in a series of their own', () => {
		expect(seriesOf(['files', 'listed', 'partial', 'only:shop'])).not.toBe(
			seriesOf(['files', 'listed', 'partial', 'only:blog'])
		);
		// from before the mark: the stack's folder names it
		expect(
			seriesOf(['files', 'partial'], ['/etc/atc-server', '/var/lib/atc-server/stacks/blog'])
		).toBe(seriesOf(['files', 'partial', 'only:blog']));
		expect(seriesOf(['files', 'listed'], ['/srv'])).toBe('files');
		const shop = snap('a1', '2026-12-20T03:00', ['files', 'partial', 'only:shop']);
		const blog = snap('b1', '2026-12-21T03:00', ['files', 'partial', 'only:blog']);
		const of: SetOf = (x) => ({
			set: x.id,
			series: seriesOf(x.tags, x.paths),
			time: x.time,
			rank: 0
		});
		expect(retentionForget([shop, blog], hostname(), of, { ...none, keepLast: 1 })).toEqual([]);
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

// regression: the files of one day and the databases of another stayed of backups no list tells the
// parts of; the policy thinned each kind by itself
describe('backups without a list of their parts', () => {
	const now = Date.parse('2026-12-29T12:00:00Z');
	const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
	const due = (newest: number, whole: number[], policy: Partial<ResticPolicy>) =>
		oldBackupsDue(
			[{ time: ago(newest + 100) }, { time: ago(newest) }],
			whole.map(ago),
			{ ...none, ...policy },
			now
		);
	it('go once the last of them is past every period of the policy', () => {
		expect(due(20, [1], { keepDaily: 7, keepWeekly: 4 })).toBe(false);
		expect(due(29, [1], { keepDaily: 7, keepWeekly: 4 })).toBe(true);
		expect(due(400, [1], { keepYearly: 2 })).toBe(false);
	});
	it('stay while too few whole backups came after them', () => {
		expect(due(90, [], { keepDaily: 7 })).toBe(false);
		expect(due(90, [95], { keepDaily: 7 })).toBe(false);
		expect(due(90, [2, 1], { keepLast: 3 })).toBe(false);
		expect(due(90, [3, 2, 1], { keepLast: 3 })).toBe(true);
	});
	it('stay under a policy that lets nothing go', () => {
		expect(due(9000, [1], {})).toBe(false);
	});
});
