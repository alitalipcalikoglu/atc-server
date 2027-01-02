import { describe, expect, it } from 'vitest';
import {
	dayStart,
	DEFAULT_DATETIME_PREFS,
	formatInstant,
	validZone,
	wallInstant,
	wallText,
	zoneOptions
} from './datetime.js';

const iso = '2026-12-15T11:29:05.000Z';

describe('formatInstant', () => {
	it('keeps the historical default: UTC, ISO order, 24-hour clock', () => {
		expect(formatInstant(iso, DEFAULT_DATETIME_PREFS, { zoneName: true })).toBe(
			'2026-12-15 11:29 UTC'
		);
		expect(formatInstant(iso, DEFAULT_DATETIME_PREFS, { seconds: true, timeOnly: true })).toBe(
			'11:29:05'
		);
	});
	it('applies zone, date order and the 12-hour clock', () => {
		const prefs = { zone: 'Europe/Istanbul', dateStyle: 'dmy', clock: '12' } as const;
		expect(formatInstant(iso, prefs, { zoneName: true })).toBe('15.12.2026 2:29 PM GMT+3');
		expect(formatInstant(iso, { ...prefs, dateStyle: 'mdy', clock: '24' })).toBe(
			'12/15/2026 14:29'
		);
		expect(formatInstant(iso, { ...prefs, dateStyle: 'dmy_slash' }, { seconds: true })).toBe(
			'15/12/2026 2:29:05 PM'
		);
		// midnight in the 12-hour clock is 12 AM, not 0 AM
		expect(formatInstant('2026-12-15T21:00:00.000Z', prefs, { timeOnly: true })).toBe('12:00 AM');
	});
	it('writes only the date', () => {
		expect(
			formatInstant(iso, { zone: 'UTC', dateStyle: 'dmy', clock: '24' }, { dateOnly: true })
		).toBe('15.12.2026');
	});
	it('falls back to UTC for an unknown zone', () => {
		expect(
			formatInstant(iso, { ...DEFAULT_DATETIME_PREFS, zone: 'Mars/Olympus' }, { zoneName: true })
		).toBe('2026-12-15 11:29 UTC');
		expect(validZone('Mars/Olympus')).toBe(false);
		expect(validZone('Europe/Istanbul')).toBe(true);
	});
});

describe('zoneOptions', () => {
	it('starts with UTC and lists the IANA zones once', () => {
		const zones = zoneOptions();
		expect(zones[0]).toBe('UTC');
		expect(zones).toContain('Europe/Istanbul');
		expect(zones.filter((z) => z === 'UTC')).toHaveLength(1);
	});
});

describe('a moment as the clock on the wall shows it', () => {
	it('goes to the instant and back, also around a change of the clocks', () => {
		const there = (text: string, zone: string) => wallInstant(text, zone).toISOString();
		expect(there('2027-01-02T06:15:30', 'Europe/Istanbul')).toBe('2027-01-02T03:15:30.000Z');
		expect(there('2027-01-02T06:15:30', 'nowhere')).toBe('2027-01-02T06:15:30.000Z');
		// summer time begins at 02:00 on 28 March
		expect(there('2027-03-28T01:59:59', 'Europe/Berlin')).toBe('2027-03-28T00:59:59.000Z');
		expect(there('2027-03-28T03:00:01', 'Europe/Berlin')).toBe('2027-03-28T01:00:01.000Z');
		expect(dayStart('2027-07-01', 'Europe/Berlin').toISOString()).toBe('2027-06-30T22:00:00.000Z');
		const at = new Date('2027-07-01T10:20:30.000Z');
		expect(wallText(at, 'Europe/Istanbul')).toBe('2027-07-01T13:20:30');
		expect(wallInstant(wallText(at, 'America/New_York'), 'America/New_York')).toEqual(at);
	});
});
