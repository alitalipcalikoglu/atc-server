import { describe, expect, it } from 'vitest';
import { MinuteWindow, rollMinuteWindows } from './minute-window.js';
import { cpuShare } from './self-usage.js';

describe('minute window', () => {
	it('gives the count and percentiles of the minute just ended, then starts again', () => {
		const w = new MinuteWindow();
		for (let i = 1; i <= 100; i++) w.add(i);
		expect(w.lastMinute).toEqual({ n: 0, p50: null, p95: null });
		rollMinuteWindows();
		expect(w.lastMinute).toEqual({ n: 100, p50: 51, p95: 96 });
		rollMinuteWindows();
		expect(w.lastMinute).toEqual({ n: 0, p50: null, p95: null });
	});

	// a burst of requests must not grow the memory: a sample is kept past the cap, the count is exact
	it('counts every value but keeps a bounded sample', () => {
		const w = new MinuteWindow();
		for (let i = 0; i < 50_000; i++) w.add(10);
		w.roll();
		expect(w.lastMinute).toEqual({ n: 50_000, p50: 10, p95: 10 });
	});

	it('turns CPU time over wall time into a share of one core', () => {
		expect(cpuShare(30_000_000, 60_000)).toBe(50);
		expect(cpuShare(600_000, 60_000)).toBe(1);
		expect(cpuShare(1, 0)).toBe(0);
	});
});
