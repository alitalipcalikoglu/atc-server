import { describe, expect, it } from 'vitest';
import { appHeight } from './pwa-viewport.js';

describe('installed app height on iOS', () => {
	it('takes the long side of the screen upright and the short side lying', () => {
		expect(appHeight(440, 956, true)).toBe(956);
		expect(appHeight(440, 956, false)).toBe(440);
		// some versions report the current orientation: same answer
		expect(appHeight(956, 440, true)).toBe(956);
		expect(appHeight(956, 440, false)).toBe(440);
	});
});
