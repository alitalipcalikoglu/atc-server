import { describe, expect, it } from 'vitest';
import { overResolution } from './self-usage.js';

// an idle panel showed "28 ms" of event loop delay: the histogram's 20 ms timer period was counted
describe('event loop delay', () => {
	it('counts only what goes past the timer period', () => {
		expect(overResolution(28_000_000)).toBeCloseTo(8);
		expect(overResolution(19_000_000)).toBe(0);
	});
});
