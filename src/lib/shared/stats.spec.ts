import { describe, expect, it } from 'vitest';
import { memoryScale } from './stats.js';

const GB = 1024 ** 3;

describe('memory chart scale', () => {
	// regression (user report): after a RAM upgrade the chart still topped out at the old peak (3.7 GB)
	it('reaches to the RAM, not to the highest use in the range', () => {
		const points = [{ memUsed: 3.7 * GB, swapUsed: 0.2 * GB }];
		expect(memoryScale(7.74 * GB, points)).toBe(7.74 * GB);
	});
	it('widens for a point above the RAM and waits for a known total', () => {
		expect(memoryScale(4 * GB, [{ memUsed: GB, swapUsed: 6 * GB }])).toBe(6 * GB);
		expect(memoryScale(0, [])).toBeUndefined();
	});
});
