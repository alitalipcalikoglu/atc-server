import { describe, expect, it } from 'vitest';
import { overResolution, RESOLUTION_MS } from './self-usage.js';

// an idle panel showed "28 ms" of event loop delay: the histogram's timer period was counted
describe('event loop delay', () => {
	it('counts only what goes past the timer period', () => {
		expect(overResolution((RESOLUTION_MS + 8) * 1e6)).toBeCloseTo(8);
		expect(overResolution((RESOLUTION_MS - 1) * 1e6)).toBe(0);
	});

	// audit 2026-12-23: at 20 ms each process woke fifty times a second for this figure alone
	it('is measured ten times a second at most', () => {
		expect(RESOLUTION_MS).toBeGreaterThanOrEqual(100);
	});
});
