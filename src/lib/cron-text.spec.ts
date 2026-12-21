import { describe, expect, it } from 'vitest';
import { cronText, scheduleText } from './cron-text.js';

describe('cronText', () => {
	it('reads the usual shapes as a sentence', () => {
		expect(cronText('0 3 * * *')).toBe('Her gün 03:00');
		expect(cronText('30 4 * * 0')).toBe('Her pazar 04:30');
		expect(cronText('0 4 * * 7')).toBe('Her pazar 04:00');
		expect(cronText('0 3 * * 1')).toBe('Her pazartesi 03:00');
		expect(cronText('15 8 * * 1-5')).toBe('Hafta içi her gün 08:15');
		expect(cronText('0 5 1 * *')).toBe('Her ayın 1. günü 05:00');
		expect(cronText('*/5 * * * *')).toBe('5 dakikada bir');
		expect(cronText('* * * * *')).toBe('Her dakika');
		expect(cronText('0 * * * *')).toBe('Saat başı');
		expect(cronText('7 * * * *')).toBe('Her saat, 07. dakikada');
		expect(cronText('0 */6 * * *')).toBe('6 saatte bir, 00. dakikada');
	});
	it('leaves the rest as the expression', () => {
		for (const cron of ['0 3 * 1 *', '0 3 1 * 1', '0 3,15 * * *', '1-5 * * * *', '@daily', ''])
			expect(cronText(cron), cron).toBeNull();
	});
	// regression: "Her gün 03:00" stood under a next run of 06:00 GMT+3 with nothing saying whose clock
	it('names the server clock beside a time of day, not beside an interval', () => {
		expect(scheduleText('0 3 * * *')).toBe('Her gün 03:00 (sunucu saati)');
		expect(scheduleText('*/10 * * * *')).toBe('10 dakikada bir');
		expect(scheduleText('0 3 * 1 *')).toBe('0 3 * 1 *');
	});
});
