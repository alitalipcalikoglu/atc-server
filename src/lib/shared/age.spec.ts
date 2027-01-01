import { describe, expect, it } from 'vitest';
import { youngerThan } from './age.js';
import { diskPercent } from './disk-percent.js';

// regression: with the clock set back by three hours, what was noted before counted as new for
// three hours: a cache of three seconds gave the same old answer all that time
describe('how old something is', () => {
	it('is within its time, past it, or from a clock that was ahead', () => {
		expect(youngerThan(1000, 500, 1000)).toBe(true);
		expect(youngerThan(1000, 500, 1499)).toBe(true);
		expect(youngerThan(1000, 500, 1500)).toBe(false);
		expect(youngerThan(1000, 500, 999)).toBe(false);
		expect(youngerThan(-Infinity, 500, 1000)).toBe(false);
		expect(youngerThan(NaN, 500, 1000)).toBe(false);
	});
});

describe('how full a disk is', () => {
	// regression: 5 % are kept for root: a disk no app can write to any more was 95 % full
	it('counts what programs may still use as its room', () => {
		expect(diskPercent({ usedBytes: 38, availableBytes: 0 })).toBe(100);
		expect(diskPercent({ usedBytes: 19, availableBytes: 19 })).toBe(50);
		expect(diskPercent({ usedBytes: 0, availableBytes: 0 })).toBe(0);
	});
});
