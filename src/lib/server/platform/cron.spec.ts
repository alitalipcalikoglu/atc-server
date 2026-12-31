import { describe, expect, it } from 'vitest';
import { cronMatches, isValidCron, minuteKey, nextRun, parseCron } from './cron.js';
import { schedule, scheduledTasks, stopScheduler, tick } from './scheduler.js';

const at = (s: string) => new Date(s);

describe('cron', () => {
	it('parses lists, ranges and steps', () => {
		const c = parseCron('*/15 1-3,22 * * 1-5');
		expect([...c.minute]).toEqual([0, 15, 30, 45]);
		expect([...c.hour]).toEqual([1, 2, 3, 22]);
		expect(c.domAny).toBe(true);
		expect(c.dowAny).toBe(false);
		expect(isValidCron('30 3 * * *')).toBe(true);
		expect(isValidCron('60 3 * * *')).toBe(false);
		expect(isValidCron('a b c d e')).toBe(false);
		expect(isValidCron('* * * *')).toBe(false);
	});

	it('matches wall-clock minutes with vixie day semantics', () => {
		const daily = parseCron('30 3 * * *');
		expect(cronMatches(daily, at('2026-12-14T03:30:00'))).toBe(true);
		expect(cronMatches(daily, at('2026-12-14T03:31:00'))).toBe(false);
		const sunday = parseCron('30 5 * * 0');
		expect(cronMatches(sunday, at('2026-12-13T05:30:00'))).toBe(true); // a Sunday
		expect(cronMatches(sunday, at('2026-12-14T05:30:00'))).toBe(false);
		const either = parseCron('0 0 1 * 1'); // 1st of month OR Monday
		expect(cronMatches(either, at('2026-12-14T00:00:00'))).toBe(true); // Monday
		expect(cronMatches(either, at('2026-12-01T00:00:00'))).toBe(true);
		expect(cronMatches(either, at('2026-12-02T00:00:00'))).toBe(false);
		expect(nextRun(daily, at('2026-12-14T03:30:00'))?.toISOString()).toBe(
			at('2026-12-15T03:30:00').toISOString()
		);
		expect(minuteKey(at('2026-12-14T03:05:00'))).toBe('2026-12-14T03:05');
	});

	// regression: `*/2` was no star, so the two day fields were "either"
	it('needs both day fields when one of them starts with a star, as cron does', () => {
		const odd = parseCron('0 0 */2 * 1'); // an odd day that is a Monday
		expect(cronMatches(odd, at('2026-12-07T00:00:00'))).toBe(true); // Monday the 7th
		expect(cronMatches(odd, at('2026-12-14T00:00:00'))).toBe(false); // Monday the 14th
		expect(cronMatches(odd, at('2026-12-09T00:00:00'))).toBe(false); // Wednesday the 9th
		const even = parseCron('0 0 1-7 * */3'); // Sunday, Wednesday, Saturday of the first week
		expect(cronMatches(even, at('2026-12-02T00:00:00'))).toBe(true);
		expect(cronMatches(even, at('2026-12-03T00:00:00'))).toBe(false);
		expect(cronMatches(even, at('2026-12-09T00:00:00'))).toBe(false);
	});

	// regression: the search ended after 366 days, so a task of 29 February had no next date
	it('finds the next leap day, over the year 2100 too, and gives up on a day that never comes', () => {
		const leap = parseCron('0 4 29 2 *');
		expect(nextRun(leap, at('2026-12-31T00:00:00'))).toEqual(at('2028-02-29T04:00:00'));
		expect(nextRun(leap, at('2096-03-01T00:00:00'))).toEqual(at('2104-02-29T04:00:00'));
		expect(nextRun(parseCron('0 0 31 2 *'), at('2026-12-31T00:00:00'))).toBeNull();
	});

	it('runs a scheduled task once per matched minute and skips while running', async () => {
		stopScheduler();
		let runs = 0;
		let release: (() => void) | undefined;
		schedule('t', '30 3 * * *', () => {
			runs++;
			return new Promise<void>((r) => (release = r));
		});
		schedule('bad', 'nope', () => Promise.resolve());
		expect(scheduledTasks()).toEqual([
			{ name: 't', expr: '30 3 * * *', valid: true },
			{ name: 'bad', expr: 'nope', valid: false }
		]);
		expect(tick(at('2026-12-14T03:30:10'))).toEqual(['t']);
		expect(tick(at('2026-12-14T03:30:40'))).toEqual([]); // same minute
		expect(tick(at('2026-12-15T03:30:00'))).toEqual([]); // still running → skipped
		release!();
		await new Promise((r) => setTimeout(r, 0));
		expect(tick(at('2026-12-16T03:30:00'))).toEqual(['t']);
		expect(runs).toBe(2);
		stopScheduler();
	});
	// a nightly task whose minute fell in a panel restart (an update at 03:29) did not run that day
	// regression: a task that threw before its first await threw out of the tick
	// and out of the timer; the panel ended, came back and ended again at the next minute
	it('takes a task that throws at once for a failed run, and runs the others and the next minute', async () => {
		stopScheduler();
		let others = 0;
		const broken = (): Promise<unknown> => {
			throw new Error('thrown before any await');
		};
		schedule('broken', '* * * * *', broken);
		schedule('plain', '* * * * *', (() => 'no promise') as unknown as () => Promise<unknown>);
		schedule('other', '* * * * *', () => Promise.resolve(others++));
		expect(tick(at('2026-12-14T03:30:10'))).toEqual(['broken', 'plain', 'other']);
		await new Promise((r) => setTimeout(r, 0));
		expect(others).toBe(1);
		// none of them is left "still running"
		expect(tick(at('2026-12-14T03:31:10'))).toEqual(['broken', 'plain', 'other']);
		await new Promise((r) => setTimeout(r, 0));
		expect(others).toBe(2);
		stopScheduler();
	});

	it('catches up the minutes it did not tick, each task once', async () => {
		stopScheduler();
		const ran: string[] = [];
		schedule('night', '30 3 * * *', () => (ran.push('night'), Promise.resolve()));
		schedule('minute', '* * * * *', () => (ran.push('minute'), Promise.resolve()));
		schedule('noon', '0 12 * * *', () => (ran.push('noon'), Promise.resolve()));
		expect(tick(at('2026-12-14T03:33:01'), at('2026-12-14T03:28:01')).sort()).toEqual([
			'minute',
			'night'
		]);
		await new Promise((r) => setTimeout(r, 0));
		// regression: a server off for longer than six hours left out its nightly and weekly work
		schedule('weekly', '41 4 * * 1', () => (ran.push('weekly'), Promise.resolve()));
		expect(tick(at('2026-12-19T03:00:01'), at('2026-12-14T04:00:00')).sort()).toEqual([
			'minute',
			'night',
			'noon',
			'weekly'
		]);
		await new Promise((r) => setTimeout(r, 0));
		// what lies further back than CATCH_UP_MS waits for its next turn
		schedule('monthly', '0 5 1 * *', () => (ran.push('monthly'), Promise.resolve()));
		expect(tick(at('2027-02-20T02:00:01'), at('2026-12-19T03:00:01'))).not.toContain('monthly');
		await new Promise((r) => setTimeout(r, 0));
		// a clock set back starts nothing twice, and nothing of the time it went back over
		expect(tick(at('2027-02-19T02:00:01'), at('2027-02-20T02:00:01'))).toEqual(['minute']);
		stopScheduler();
	});
});
