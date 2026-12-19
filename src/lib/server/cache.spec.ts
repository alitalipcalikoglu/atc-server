import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cached, bustScope, resetCaches } from './cache.js';

describe('Cached', () => {
	afterEach(() => {
		resetCaches();
		vi.useRealTimers();
	});

	it('serves the value within the TTL and loads again after it or on refresh', async () => {
		vi.useFakeTimers();
		let n = 0;
		const c = new Cached('t', ['home'], 1000, () => Promise.resolve(++n));
		expect(await c.get()).toBe(1);
		expect(await c.get()).toBe(1);
		vi.advanceTimersByTime(1001);
		expect(await c.get()).toBe(2);
		expect(await c.refresh()).toBe(3);
		expect(c.peek()?.value).toBe(3);
	});

	it('shares one load between concurrent callers and keys by the arguments', async () => {
		let n = 0;
		const c = new Cached('t', ['home'], 1000, (k: string) => Promise.resolve(`${k}${++n}`));
		const [a, b] = await Promise.all([c.get('x'), c.get('x')]);
		expect(a).toBe('x1');
		expect(b).toBe('x1');
		expect(await c.get('y')).toBe('y2');
		expect(c.peek('x')?.value).toBe('x1');
		expect(c.peek('z')).toBeNull();
	});

	it('busting a scope empties only the caches of that scope', async () => {
		let n = 0;
		const home = new Cached('home-only', ['home'], 60_000, () => Promise.resolve(++n));
		const both = new Cached('home+backups', ['home', 'backups'], 60_000, () =>
			Promise.resolve(++n)
		);
		await home.get();
		await both.get();
		expect(bustScope('backups')).toEqual(['home+backups']);
		expect(home.peek()).not.toBeNull();
		expect(both.peek()).toBeNull();
		// the registry also holds the caches of the other tests
		expect(
			bustScope('home')
				.filter((n) => n !== 't')
				.sort()
		).toEqual(['home+backups', 'home-only']);
	});

	it('does not keep a load that began before the cache was dropped', async () => {
		const done: ((v: string) => void)[] = [];
		const c = new Cached('t', ['home'], 1000, () => new Promise<string>((r) => done.push(r)));
		const old = c.get();
		c.invalidate();
		const fresh = c.get();
		done[1]?.('new');
		expect(await fresh).toBe('new');
		done[0]?.('old');
		expect(await old).toBe('old');
		expect(c.peek()?.value).toBe('new');
	});

	it('does not cache a failed load', async () => {
		let n = 0;
		const c = new Cached('t', ['home'], 1000, () =>
			++n === 1 ? Promise.reject(new Error('down')) : Promise.resolve(n)
		);
		await expect(c.get()).rejects.toThrow('down');
		expect(c.peek()).toBeNull();
		expect(await c.get()).toBe(2);
	});

	// regression (user report): an expired entry stayed in memory forever, and every new argument set
	// (each directory listed) added one more
	it('keeps at most its limit, least recently used first, and sweeps what expired', async () => {
		const c = new Cached('lru', [], 1_000, (n: number) => Promise.resolve(n * 2), 3);
		for (const n of [1, 2, 3]) await c.get(n);
		await c.get(1); // used again: 2 is now the least recently used
		await c.get(4);
		expect(c.size).toBe(3);
		expect(c.peek(2)).toBeNull();
		expect(c.peek(1)?.value).toBe(2);
		c.sweep(Date.now() + 1_500);
		expect(c.size).toBe(3);
		c.sweep(Date.now() + 2_500);
		expect(c.size).toBe(0);
	});
});
