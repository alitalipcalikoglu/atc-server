import { afterEach, describe, expect, it, vi } from 'vitest';
import { longestBlock, RateLimiter, reserveAll } from './ratelimit.js';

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

// regression: attempts whose check waits in line were let in without an end and all checked
describe('RateLimiter places', () => {
	it('lets in as many as may still fail and gives the places back', () => {
		const l = new RateLimiter(3, MIN, MIN);
		l.fail('a');
		const one = l.reserve('a')!;
		const two = l.reserve('a')!;
		expect(l.reserve('a')).toBeNull();
		expect(l.reserve('b')).not.toBeNull();
		// not checked at all: nothing counted
		one();
		one();
		const three = l.reserve('a')!;
		expect(l.reserve('a')).toBeNull();
		l.fail('a');
		two();
		l.fail('a');
		three();
		expect(l.blockedFor('a')).toBeGreaterThan(0);
		expect(l.reserve('a')).toBeNull();
	});

	it('takes a place in every limiter or in none', () => {
		const a = new RateLimiter(1, MIN);
		const b = new RateLimiter(1, MIN);
		const held = b.reserve('k')!;
		const both = [() => a.reserve('k'), () => b.reserve('k')];
		expect(reserveAll(both)).toBeNull();
		held();
		expect(reserveAll(both)).not.toBeNull();
	});
});

describe('RateLimiter memory', () => {
	it('drops addresses whose window and lock are over, without a timer', () => {
		const l = new RateLimiter(3, 60_000, 120_000);
		const t0 = 1_000_000;
		for (let i = 0; i < 500; i++) l.fail(`10.0.${i >> 8}.${i & 255}`, t0);
		for (let i = 0; i < 3; i++) l.fail('203.0.113.9', t0); // locked
		expect(l.size).toBe(501);
		// the window is over for the 500, the lock still holds for the one
		l.fail('198.51.100.1', t0 + 61_000);
		expect(l.size).toBe(2);
		expect(l.blockedFor('203.0.113.9', t0 + 61_000)).toBeGreaterThan(0);
		l.fail('198.51.100.2', t0 + 200_000);
		expect(l.size).toBe(1);
	});

	it('keeps at most its key cap, the least recently seen going first', () => {
		const l = new RateLimiter(2, 60_000, 0, 100);
		for (let i = 0; i < 1000; i++) l.fail(`k${i}`, 1000 + i);
		expect(l.size).toBe(100);
		l.fail('k950', 3000); // seen again: it moves to the back
		for (let i = 0; i < 99; i++) l.fail(`n${i}`, 3001);
		expect(l.blockedFor('k950', 3002)).toBeGreaterThan(0);
		expect(l.blockedFor('k900', 3002)).toBe(0);
		expect(l.size).toBe(100);
	});
});

// regression: a clock set back by three hours kept a lock of a quarter of an hour for three hours
describe('RateLimiter and the clock', () => {
	afterEach(() => void vi.useRealTimers());
	it('ends a lock in its time when the clock is set back', () => {
		vi.useFakeTimers({ now: new Date('2026-12-26T13:00:00Z') });
		const l = new RateLimiter(1, 15 * MIN, 15 * MIN);
		l.fail('ip');
		expect(l.blockedFor('ip')).toBe(15 * 60);
		vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
		expect(l.blockedFor('ip')).toBe(15 * 60);
		vi.advanceTimersByTime(15 * MIN);
		expect(l.blockedFor('ip')).toBe(0);
	});
});
