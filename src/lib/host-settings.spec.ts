import { describe, expect, it } from 'vitest';
import { localeName, swappinessOptions, timeOptions } from './host-settings.js';

describe('choices of the server settings', () => {
	it('keeps a saved value that is not among the usual ones', () => {
		expect(timeOptions('06:00')).toHaveLength(48);
		const times = timeOptions('03:17').map((o) => o.value);
		expect(times.indexOf('03:17')).toBe(times.indexOf('03:00') + 1);
		expect(swappinessOptions(60)).toHaveLength(3);
		expect(swappinessOptions(1).at(-1)?.value).toBe('1');
	});
	it('names a locale by its language and country', () => {
		expect(localeName('tr_TR.UTF-8', 'en')).toBe('Turkish (Türkiye)');
		expect(localeName('ca_ES@valencia', 'en')).toBe('Catalan (Spain, valencia)');
		expect(localeName('C.UTF-8', 'en')).toBe('C.UTF-8');
	});
});
