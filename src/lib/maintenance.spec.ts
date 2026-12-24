import { describe, expect, it } from 'vitest';
import { settingSchemas } from '#lib/server/settings.js';
import {
	CACHE_LIMIT,
	DAY_TIME,
	dailyCron,
	LOG_LIMITS,
	RECORD_LIMITS,
	RELEASE_LIMIT
} from './maintenance.js';

describe('maintenance settings', () => {
	it('keeps the form limits and the setting schema the same', () => {
		const schema = settingSchemas.maintenance;
		const defaults = schema.parse({}) as Record<string, number>;
		for (const l of [
			...Object.values(RECORD_LIMITS),
			...Object.values(LOG_LIMITS).flat(),
			RELEASE_LIMIT,
			CACHE_LIMIT
		]) {
			const ok = (v: number) => schema.safeParse({ [l.field]: v }).success;
			expect([l.min - 1, l.min, l.max, l.max + 1].map(ok), l.field).toEqual([
				false,
				true,
				true,
				false
			]);
			expect(defaults[l.field], l.field).toBe(l.default);
		}
	});
	it('reads a time of the day and turns it into a daily cron line', () => {
		expect(['00:00', '23:59', '04:45'].every((t) => DAY_TIME.test(t))).toBe(true);
		expect(['24:00', '4:45', '04:60', '04:45:00', ''].some((t) => DAY_TIME.test(t))).toBe(false);
		expect(dailyCron('04:05')).toBe('5 4 * * *');
	});
});
