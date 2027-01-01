import { describe, expect, it } from 'vitest';
import {
	isUnmarked,
	pageOf,
	pendingRetryMs,
	pauseChosen,
	pausePage,
	backupIssues,
	checkPresetCron,
	checkPresetFor,
	retentionPresetFor,
	retentionPresetPolicy,
	generatePassword,
	parseLines,
	presetCron,
	presetFor,
	retentionSummary,
	runKind,
	itemKey,
	scopeTag,
	runSeconds,
	runTone,
	snapshotKind
} from './backups.js';

const policy = {
	keepLast: 0,
	keepHourly: 0,
	keepDaily: 7,
	keepWeekly: 4,
	keepMonthly: 12,
	keepYearly: 0
};

describe('backup helpers', () => {
	it('maps cron expressions to presets and back', () => {
		expect(presetFor('0 3 * * *')).toBe('nightly');
		expect(presetFor(' 0  */6 * * * ')).toBe('six_hours');
		expect(presetFor('30 3 * * *')).toBe('custom');
		expect(presetCron('weekly')).toBe('0 4 * * 0');
		expect(presetCron('custom')).toBeUndefined();
		// the check schedule: "off" is the empty cron
		expect(checkPresetFor('')).toBe('off');
		expect(checkPresetFor('0 5 * * 0')).toBe('weekly');
		expect(checkPresetFor('15 5 * * 0')).toBe('custom');
		expect(checkPresetCron('off')).toBe('');
		expect(checkPresetCron('monthly')).toBe('0 5 1 * *');
		// retention presets round-trip and anything else is custom
		const long = retentionPresetPolicy('long');
		expect(long).toMatchObject({ keepDaily: 7, keepWeekly: 4, keepMonthly: 12, keepYearly: 3 });
		expect(retentionPresetFor(long!)).toBe('long');
		expect(retentionPresetFor({ ...long!, keepYearly: 0 })).toBe('custom');
		expect(retentionPresetPolicy('custom')).toBeUndefined();
	});

	it('summarises the retention policy, skipping zero values', () => {
		expect(retentionSummary(policy)).toBe('12 aylık, 4 haftalık, 7 günlük tutulur.');
		expect(retentionSummary({ ...policy, keepDaily: 0, keepWeekly: 0, keepMonthly: 0 })).toContain(
			'en az bir'
		);
	});

	it('generates distinct passwords of the asked length from the safe alphabet', () => {
		const a = generatePassword();
		expect(a).toHaveLength(32);
		expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
		expect(generatePassword()).not.toBe(a);
		expect(generatePassword(48)).toHaveLength(48);
	});

	it('splits textarea values into trimmed non-empty lines', () => {
		expect(parseLines(' /srv/a \r\n\n/srv/b\n  ')).toEqual(['/srv/a', '/srv/b']);
	});

	it('classifies snapshot tags and run kinds', () => {
		expect(snapshotKind(['files'])).toEqual({ kind: 'files' });
		expect(snapshotKind(['db', 'db:pg1'])).toEqual({ kind: 'db', id: 'pg1' });
		expect(snapshotKind(['x'])).toEqual({ kind: 'other' });
		expect(runKind('db:pg1')).toEqual({ kind: 'db', id: 'pg1' });
		expect(runKind('forget')).toEqual({ kind: 'forget' });
		expect(runKind('weird')).toEqual({ kind: 'other' });
		// a folder by its path, in characters a tag and a kind take
		const path = '/srv/çok özel/a_b:c (1)';
		const key = itemKey({ kind: 'folder', id: path });
		expect(key).toMatch(/^folder:[A-Za-z0-9._-]+$/);
		expect(runKind(`place:${key}`)).toEqual({ kind: 'place', name: path });
		expect(runKind(`backup:before:${key}`)).toEqual({ kind: 'backupBefore', name: path });
		expect(scopeTag(itemKey({ kind: 'folder', id: `/${'ö'.repeat(900)}` })).length).toBeLessThan(
			150
		);
		expect(itemKey({ kind: 'site', id: 'home' })).toBe('site:home');
	});

	it('measures run durations', () => {
		expect(runSeconds('2026-12-01T00:00:00Z', '2026-12-01T00:01:30Z')).toBe(90);
		expect(runSeconds('2026-12-01T00:00:00Z', null)).toBeNull();
	});

	it('flags a failed last run, or a stale one only while the schedule is on', () => {
		const now = new Date('2026-12-10T12:00:00Z');
		const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
		const base = { enabled: true, hasRepo: true, now };
		expect(backupIssues({ ...base, hasRepo: false, last: null })).toEqual([]);
		expect(backupIssues({ ...base, last: { status: 'failed', startedAt: at(1) } })).toEqual([
			'failed'
		]);
		expect(backupIssues({ ...base, last: { status: 'ok', startedAt: at(47) } })).toEqual([]);
		expect(backupIssues({ ...base, last: { status: 'ok', startedAt: at(49) } })).toEqual(['stale']);
		expect(backupIssues({ ...base, last: null })).toEqual(['stale']);
		expect(backupIssues({ ...base, enabled: false, last: null })).toEqual([]);
		expect(
			backupIssues({ ...base, enabled: false, last: { status: 'failed', startedAt: at(100) } })
		).toEqual(['failed']);
		// an incomplete backup is not a good one, scheduled or not
		expect(backupIssues({ ...base, last: { status: 'partial', startedAt: at(1) } })).toEqual([
			'partial'
		]);
		expect(
			backupIssues({ ...base, enabled: false, last: { status: 'partial', startedAt: at(1) } })
		).toEqual(['partial']);
		expect(runKind('backup:stack:shop')).toEqual({ kind: 'backupStack', name: 'shop' });
		expect(runTone('partial')).toBe('warn');
	});
});

describe('what stops during a backup, for hundreds of choices', () => {
	const choices = [
		{ target: 'app:1', kind: 'app' as const, name: 'Shop' },
		...Array.from({ length: 150 }, (_, i) => ({
			target: `container:web-${i}`,
			kind: 'container' as const,
			name: `web-${i}`
		}))
	];
	it('pages what is not chosen yet, by search and kind', () => {
		const first = pausePage(choices, ['app:1'], { q: '', kind: null, offset: 0 });
		expect(first.items).toHaveLength(100);
		expect(first).toMatchObject({ total: 150, next: 100, counts: { app: 0, container: 150 } });
		expect(pausePage(choices, [], { q: 'web-14', kind: null, offset: 0 }).total).toBe(11);
		expect(pausePage(choices, [], { q: '', kind: 'app', offset: 0 }).items).toEqual([choices[0]]);
		expect(pausePage(choices, [], { q: '', kind: null, offset: 100 }).next).toBeNull();
	});
	// regression: a chosen app that was deleted dropped off the plan unseen
	it('keeps a chosen one that no longer exists, marked', () => {
		expect(pauseChosen(choices, ['app:1', 'stack:gone'])).toEqual([
			{ ...choices[0], gone: false },
			{ target: 'stack:gone', kind: 'stack', name: 'gone', gone: true }
		]);
	});
});

// regression: the snapshot list showed up to 200 of each path, never more and never a page further
describe('pageOf', () => {
	const list = Array.from({ length: 123 }, (_, i) => i);
	it('gives the wanted page of the whole list and how many there are', () => {
		expect(pageOf(list, 1, 50)).toMatchObject({ page: 1, pages: 3, total: 123 });
		expect(pageOf(list, 3, 50).rows).toEqual(list.slice(100));
		expect(pageOf(list, 2, 50).rows[0]).toBe(50);
	});
	it('falls back to the nearest page that exists', () => {
		expect(pageOf(list, 9, 50).page).toBe(3);
		expect(pageOf(list, 0, 50).page).toBe(1);
		expect(pageOf([], 4, 50)).toEqual({ rows: [], page: 1, pages: 1, total: 0 });
	});
});

// regression: a repository that took minutes was asked for every 3 seconds all the while
describe('asking again for what is still being read', () => {
	it('waits twice as long each time, half a minute at most', () => {
		expect([0, 1, 2, 3, 4, 5, 50].map(pendingRetryMs)).toEqual([
			3000, 6000, 12_000, 24_000, 30_000, 30_000, 30_000
		]);
	});
});

it('knows the parts of a backup from before they were marked, and no snapshot made by hand', () => {
	for (const tags of [['files'], ['db', 'db:x'], ['docker', 'stack:x', 'files'], ['manifest']])
		expect(isUnmarked(tags)).toBe(true);
	expect(isUnmarked(['files', 'set:abc'])).toBe(false);
	expect(isUnmarked(['manifest', 'set:abc'])).toBe(false);
	expect(isUnmarked(['by-hand'])).toBe(false);
	expect(isUnmarked([])).toBe(false);
});
