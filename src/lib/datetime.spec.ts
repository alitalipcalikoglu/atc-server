import { describe, expect, it } from 'vitest';
import { DEFAULT_DATETIME_PREFS, formatInstant, validZone, zoneOptions } from './datetime.js';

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
