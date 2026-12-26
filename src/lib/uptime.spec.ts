import { describe, expect, it } from 'vitest';
import { keptRanges } from './ranges.js';
import { RANGE_VALUES } from './shared/stats.js';
import {
	UPTIME_HISTORY_RANGES,
	UPTIME_INTERVALS,
	uptimeAlertDelay,
	uptimeIntervalLabel
} from './uptime.js';

describe('keptRanges', () => {
	it('offers a longer range once more than the shorter one is kept', () => {
		expect(keptRanges(UPTIME_HISTORY_RANGES, 30)).toEqual(['24h', '7d', '30d']);
		expect(keptRanges(UPTIME_HISTORY_RANGES, 60)).toEqual(['24h', '7d', '30d', '90d']);
		expect(keptRanges(UPTIME_HISTORY_RANGES, 90)).toEqual(['24h', '7d', '30d', '90d']);
		expect(keptRanges(UPTIME_HISTORY_RANGES, 365)).toEqual(['24h', '7d', '30d', '90d', '365d']);
		// the server's charts (audit 2026-12-26): a year could be kept, and no chart showed more than 30 days
		expect(keptRanges(RANGE_VALUES, 7)).toEqual(['1h', '24h', '7d']);
		expect(keptRanges(RANGE_VALUES, 365)).toEqual([...RANGE_VALUES]);
	});
});

describe('uptime intervals', () => {
	// user request: monitors can also run every 30 minutes, hour, 4, 12 and 24 hours
	it('offers every minute up to once a day, whole hours said in hours', () => {
		expect(UPTIME_INTERVALS).toEqual([1, 5, 15, 30, 60, 240, 720, 1440]);
		expect(UPTIME_INTERVALS.map(uptimeIntervalLabel)).toEqual([
			'1 dakikada bir',
			'5 dakikada bir',
			'15 dakikada bir',
			'30 dakikada bir',
			'1 saatte bir',
			'4 saatte bir',
			'12 saatte bir',
			'24 saatte bir'
		]);
	});

	// user request: the field says how late an outage can be reported at the chosen interval
	it('says how late an outage can be reported: the set failures times the interval', () => {
		expect(uptimeAlertDelay(60, 3)).toBe('3 saat');
		expect(uptimeAlertDelay(1440, 1)).toBe('24 saat');
		expect(uptimeAlertDelay(5, 5)).toBe('25 dakika');
		expect(UPTIME_INTERVALS.map((v) => uptimeAlertDelay(v))).toEqual([
			'2 dakika',
			'10 dakika',
			'30 dakika',
			'1 saat',
			'2 saat',
			'8 saat',
			'24 saat',
			'2 gün'
		]);
	});
});
