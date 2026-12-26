import { describe, expect, it } from 'vitest';
import {
	formatBytes,
	formatDuration,
	formatPercent,
	formatRate,
	formatTime,
	formatZonedDateTime,
	formatDate
} from './format.js';

describe('formatBytes', () => {
	it('scales binary units', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(1023)).toBe('1023 B');
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(formatBytes(10 * 1024 ** 2)).toBe('10 MB');
		expect(formatBytes(3.5 * 1024 ** 3)).toBe('3.5 GB');
	});
});

describe('formatRate', () => {
	it('appends /s to the byte size', () => {
		expect(formatRate(0)).toBe('0 B/s');
		expect(formatRate(2048)).toBe('2.0 KB/s');
		expect(formatRate(5 * 1024 ** 2)).toBe('5.0 MB/s');
	});
});

describe('formatPercent', () => {
	it('uses one decimal below 10 and whole numbers above', () => {
		expect(formatPercent(0)).toBe('0.0%');
		expect(formatPercent(4.26)).toBe('4.3%');
		expect(formatPercent(45.4)).toBe('45%');
		expect(formatPercent(100)).toBe('100%');
	});
});

describe('formatDuration', () => {
	it('returns a non-empty string for minutes, hours and days', () => {
		expect(formatDuration(90)).toMatch(/1/);
		expect(formatDuration(3 * 3600 + 120)).toMatch(/3/);
		expect(formatDuration(2 * 86400 + 3600)).toMatch(/2/);
	});
});

describe('formatTime', () => {
	it('formats the UTC time of day', () => {
		expect(formatTime('2026-12-14T06:03:09.000Z')).toBe('06:03:09');
	});
});

describe('formatZonedDateTime', () => {
	it('shows the wall-clock time of the zone with its offset name', () => {
		expect(formatZonedDateTime('2026-12-15T11:29:05.000Z', 'Europe/Istanbul')).toBe(
			'2026-12-15 14:29:05 GMT+3'
		);
		expect(formatZonedDateTime('2026-12-15T23:30:00.000Z', 'America/New_York')).toBe(
			'2026-12-15 18:30:00 GMT-5'
		);
		expect(formatZonedDateTime('2026-12-15T11:29:05.000Z', 'Etc/UTC')).toBe(
			'2026-12-15 11:29:05 UTC'
		);
	});
	it('falls back to UTC for an unknown zone', () => {
		expect(formatZonedDateTime('2026-12-15T11:29:05.000Z', 'Mars/Olympus')).toBe(
			'2026-12-15 11:29:05 UTC'
		);
	});
});

// The Server tab of the mail gave the whole time of its certificate: "Invalid time value", and the
// page did not open once the certificate was an authority's
describe('formatDate', () => {
	it('takes a day and a whole time alike', () => {
		expect(formatDate('2027-02-24T23:43:46.542Z')).toBe(formatDate('2027-02-24'));
		expect(formatDate('2027-02-24')).toContain('2027');
	});
});
