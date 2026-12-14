import { describe, expect, it } from 'vitest';
import { longestBlock, RateLimiter } from './ratelimit.js';

const MIN = 60_000;

describe('RateLimiter with lock', () => {
	it('locks for the lock duration after the limit and then unlocks', () => {
		const l = new RateLimiter(3, 15 * MIN, 15 * MIN);
		const t = 1_000_000;
		l.fail('ip', t);
		l.fail('ip', t + 1000);
		expect(l.blockedFor('ip', t + 2000)).toBe(0);
		l.fail('ip', t + 2000);
		expect(l.blockedFor('ip', t + 3000)).toBe(15 * 60 - 1);
		expect(l.blockedFor('ip', t + 2000 + 15 * MIN - 1)).toBeGreaterThan(0);
		expect(l.blockedFor('ip', t + 2000 + 15 * MIN)).toBe(0);
		expect(l.blockedFor('other', t + 3000)).toBe(0);
	});

	it('only counts failures inside the window', () => {
		const l = new RateLimiter(3, 15 * MIN, 15 * MIN);
		l.fail('k', 0);
		l.fail('k', 1000);
		l.fail('k', 16 * MIN);
		expect(l.blockedFor('k', 16 * MIN)).toBe(0);
	});

	it('reset clears failures and locks', () => {
		const l = new RateLimiter(1, MIN, MIN);
		l.fail('k', 0);
		expect(l.blockedFor('k', 1)).toBeGreaterThan(0);
		l.reset('k');
		expect(l.blockedFor('k', 1)).toBe(0);
	});
});

describe('RateLimiter sliding window without lock', () => {
	it('blocks while the window is full and frees when the oldest hit expires', () => {
		const l = new RateLimiter(5, 5 * MIN);
		for (let i = 0; i < 5; i++) l.fail('s', i * 1000);
		expect(l.blockedFor('s', 10_000)).toBeGreaterThan(0);
		expect(l.blockedFor('s', 5 * MIN)).toBe(0);
	});

	it('longestBlock returns the largest remaining block', () => {
		const a = new RateLimiter(1, MIN, MIN);
		const b = new RateLimiter(1, MIN, 10 * MIN);
		a.fail('x', 0);
		b.fail('y', 0);
		expect(
			longestBlock(
				[
					[a, 'x'],
					[b, 'y']
				],
				1000
			)
		).toBe(10 * 60 - 1);
		expect(longestBlock([], 0)).toBe(0);
	});
});
