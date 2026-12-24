import { describe, expect, it } from 'vitest';
import { nextDelay, STABLE_MS } from './sse-client.svelte.js';

// audit 2026-12-23: the wait started over at every open, so a stream the server ended right after
// opening it was opened again every second for as long as the page was there
describe('the wait before an event stream is opened again', () => {
	it('doubles while the stream never opens or closes right after it opened', () => {
		let delay = 1000;
		const waits: number[] = [];
		for (const openMs of [null, 20, 50, null, 300, 900, 100]) {
			const d = nextDelay(delay, openMs);
			waits.push(d.wait);
			delay = d.next;
		}
		expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
	});

	it('starts short again after a stream that worked for a while', () => {
		expect(nextDelay(30_000, STABLE_MS)).toEqual({ wait: 1000, next: 2000 });
		expect(nextDelay(16_000, STABLE_MS - 1)).toEqual({ wait: 16_000, next: 30_000 });
	});
});
