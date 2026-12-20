import { describe, expect, it } from 'vitest';
import { keptRanges, UPTIME_INTERVALS, uptimeAlertDelay, uptimeIntervalLabel } from './uptime.js';

describe('keptRanges', () => {
	it('offers a longer range once more than the shorter one is kept', () => {
		expect(keptRanges(30)).toEqual(['24h', '7d', '30d']);
		expect(keptRanges(60)).toEqual(['24h', '7d', '30d', '90d']);
		expect(keptRanges(90)).toEqual(['24h', '7d', '30d', '90d']);
		expect(keptRanges(365)).toEqual(['24h', '7d', '30d', '90d', '365d']);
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
