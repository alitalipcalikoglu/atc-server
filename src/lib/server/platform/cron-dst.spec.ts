import { afterEach, describe, expect, it, vi } from 'vitest';
import { cronMatches, parseCron, skippedMatch } from './cron.js';
import { followTimezone } from '#lib/server/host/system-settings.js';
import { schedule, tick, unschedule } from './scheduler.js';

const zone = process.env.TZ;
afterEach(() => {
	if (zone === undefined) delete process.env.TZ;
	else process.env.TZ = zone;
	unschedule('dst-test');
});

/** Ticks every minute from `from` to `to` (UTC) and returns when the task was started. */
function runs(expr: string, from: string, to: string): string[] {
	const started: string[] = [];
	schedule('dst-test', expr, () => Promise.resolve());
	let last: Date | null = null;
	for (let t = Date.parse(from); t <= Date.parse(to); t += 60_000) {
		const now = new Date(t);
		if (tick(now, last).includes('dst-test'))
			started.push(
				`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
			);
		last = now;
	}
	return started;
}

// audit 2026-12-23: what was due in the hour the clocks skip never ran that day. The nightly backup
// is at 03:00, the hour every zone of eastern Europe skips once a year.
describe('a schedule in the hour the clocks skip', () => {
	it('runs once right after the jump: 03:00 in Athens at 04:00', () => {
		process.env.TZ = 'Europe/Athens';
		// 2027-03-28: 03:00 becomes 04:00 (01:00 UTC)
		expect(runs('0 3 * * *', '2027-03-27T22:00:00Z', '2027-03-28T04:00:00Z')).toEqual(['04:00']);
	});

	it('runs once right after the jump: 02:30 in Berlin at 03:00', () => {
		process.env.TZ = 'Europe/Berlin';
		expect(runs('30 2 * * *', '2027-03-27T22:00:00Z', '2027-03-28T04:00:00Z')).toEqual(['03:00']);
	});

	it('runs once when the hour comes twice in autumn', () => {
		process.env.TZ = 'Europe/Berlin';
		// 2027-10-31: 03:00 becomes 02:00, so 02:30 is there twice
		expect(runs('30 2 * * *', '2027-10-30T22:00:00Z', '2027-10-31T04:00:00Z')).toEqual(['02:30']);
	});

	it('does not run twice what is due both in the skipped hour and right after it', () => {
		process.env.TZ = 'Europe/Athens';
		expect(runs('0 3,4 * * *', '2027-03-27T22:00:00Z', '2027-03-28T04:30:00Z')).toEqual(['04:00']);
	});

	it('is seen in the first minute after the jump only, and on no other night', () => {
		process.env.TZ = 'Europe/Athens';
		const cron = parseCron('0 3 * * *');
		expect(skippedMatch(cron, new Date('2027-03-28T01:00:00Z'))).toBe(true);
		expect(skippedMatch(cron, new Date('2027-03-28T01:01:00Z'))).toBe(false);
		expect(skippedMatch(cron, new Date('2027-03-29T01:00:00Z'))).toBe(false);
		// the day of the week is the one of the skipped minute
		expect(skippedMatch(parseCron('0 3 * * 0'), new Date('2027-03-28T01:00:00Z'))).toBe(true);
		expect(skippedMatch(parseCron('0 3 * * 1'), new Date('2027-03-28T01:00:00Z'))).toBe(false);
	});
});

// audit 2026-12-23: the panel went on in the old zone until it was started again
describe('a time zone changed in the panel', () => {
	it('is the zone of the schedules from that moment on', () => {
		process.env.TZ = 'UTC';
		const at = new Date('2027-01-15T18:00:00Z');
		const three = parseCron('0 3 * * *');
		expect(at.getTimezoneOffset()).toBe(0);
		expect(cronMatches(three, at)).toBe(false);
		followTimezone('Asia/Tokyo');
		expect(at.getTimezoneOffset()).toBe(-540);
		// 18:00 UTC is 03:00 in Tokyo
		expect(cronMatches(three, at)).toBe(true);
		vi.useRealTimers();
	});
});
