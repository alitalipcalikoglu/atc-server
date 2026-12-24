import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveLines, replaces, withAdded } from './live-lines.svelte.js';

describe('lines loaded with the page, against lines that are followed live', () => {
	// audit 2026-12-23: any reload of the page's data switched the live log off
	it('leave a live log alone unless it is another record or the log was cleared', () => {
		const shown = { live: true, key: 'app-1', shownKey: 'app-1' };
		expect(replaces({ ...shown, loaded: 200 })).toBe(false);
		// could not be read: says nothing about the log
		expect(replaces({ ...shown, loaded: null })).toBe(false);
		expect(replaces({ ...shown, loaded: 0 })).toBe(true);
		expect(replaces({ ...shown, key: 'app-2', loaded: 200 })).toBe(true);
		// not followed: what was loaded is what is shown
		expect(replaces({ ...shown, live: false, loaded: 200 })).toBe(true);
		expect(replaces({ live: false, key: 'app-1', shownKey: null, loaded: null })).toBe(true);
	});

	it('keeps the newest lines within the limit', () => {
		expect(withAdded([1, 2, 3], [4, 5], 4)).toEqual([2, 3, 4, 5]);
		expect(withAdded([1], [2], 4)).toEqual([1, 2]);
		expect(withAdded([], [1, 2, 3, 4, 5, 6], 4)).toEqual([3, 4, 5, 6]);
	});
});

describe('a log that is followed', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('requestAnimationFrame', undefined);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	// audit 2026-12-23: every line copied the whole list and scrolled the pane again
	it('adds the lines of one frame together', () => {
		const log = new LiveLines<number>(1000);
		log.load('a', [0], true);
		const lists = new Set<readonly number[]>([log.rows]);
		for (let i = 1; i <= 500; i++) log.add(i);
		expect(log.rows).toEqual([0]);
		vi.advanceTimersByTime(20);
		lists.add(log.rows);
		expect(log.rows).toHaveLength(501);
		expect(lists.size).toBe(2);
	});

	it('stays live through a reload of the page, and ends for another record', () => {
		const log = new LiveLines<string>(10);
		expect(log.load('app-1', ['a', 'b'])).toBe(true);
		log.live = true;
		log.add('c');
		vi.advanceTimersByTime(20);
		expect(log.load('app-1', ['a', 'b', 'c', 'd'])).toBe(false);
		expect(log.live).toBe(true);
		expect(log.rows).toEqual(['a', 'b', 'c']);
		// lines still waiting for their frame belong to the old record
		log.add('late');
		expect(log.load('app-2', ['x'])).toBe(true);
		vi.advanceTimersByTime(20);
		expect(log.rows).toEqual(['x']);
		expect(log.live).toBe(false);
	});

	it('bounds what waits while no frame comes, and starts over when the stream replays', () => {
		const log = new LiveLines<number>(3);
		log.load('a', [1, 2], true);
		for (let i = 0; i < 10; i++) log.add(i);
		// a new connection: the pane keeps its lines until the first of the replay comes
		log.renew();
		vi.advanceTimersByTime(20);
		expect(log.rows).toEqual([1, 2]);
		log.add(42);
		vi.advanceTimersByTime(20);
		expect(log.rows).toEqual([42]);
		for (let i = 0; i < 10; i++) log.add(i);
		vi.advanceTimersByTime(20);
		expect(log.rows).toEqual([7, 8, 9]);
	});

	it('shows at once what waits when the stream ends', () => {
		const log = new LiveLines<string>(10);
		log.load('job', ['old'], true);
		log.renew();
		log.add('last line');
		log.flush();
		expect(log.rows).toEqual(['last line']);
		// a connection that brought nothing: the lines of the one before are gone with it
		log.renew();
		log.flush();
		expect(log.rows).toEqual([]);
	});
});
