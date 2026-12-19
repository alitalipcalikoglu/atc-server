import { describe, expect, it } from 'vitest';
import { mapLimit } from './limit.js';

describe('mapLimit', () => {
	it('runs at most `limit` at once, starts the next as one ends and keeps the order', async () => {
		let running = 0;
		let most = 0;
		const started: number[] = [];
		const out = await mapLimit([30, 5, 5, 5, 5], 2, async (ms, i) => {
			started.push(i);
			running++;
			most = Math.max(most, running);
			await new Promise((r) => setTimeout(r, ms));
			running--;
			return i * 10;
		});
		expect(out).toEqual([0, 10, 20, 30, 40]);
		expect(most).toBe(2);
		// the slow first item does not hold the rest back in fixed groups
		expect(started).toEqual([0, 1, 2, 3, 4]);
	});

	it('handles no items', async () => {
		expect(await mapLimit([], 4, () => Promise.resolve(1))).toEqual([]);
	});
});
