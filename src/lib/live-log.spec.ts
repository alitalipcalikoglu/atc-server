import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseHandlers } from './sse-client.svelte.js';

const opened = vi.hoisted(() => ({ handlers: null as SseHandlers | null }));
vi.mock('./sse-client.svelte.js', () => ({
	createSseClient: () => ({
		connected: true,
		start: (_url: () => string, handlers: SseHandlers) => {
			opened.handlers = handlers;
			return () => undefined;
		}
	})
}));
import { LiveLog, SETTLED_MS } from './live-log.svelte.js';

const send = (event: string, data: string) => opened.handlers!.events[event](data, () => undefined);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// regression: the server said that the source had failed and the page showed a live log all the same
describe('a log followed live', () => {
	const followed = () => {
		const log = new LiveLog<{ id: number; text: string }>(10);
		log.live = true;
		const stop = log.follow(
			() => '/x',
			'log',
			(text: string) => ({ id: log.nextId(), text }),
			{ replays: false }
		)!;
		return { log, stop };
	};
	const failure = JSON.stringify({ reason: 'failed', message: 'no such unit' });

	it('is not followed while its switch is off', () => {
		const log = new LiveLog<string>(10);
		expect(log.follow(() => '/x', 'log', String, { replays: false })).toBeUndefined();
	});

	it('says why its source could not be followed, until a connection holds', () => {
		const { log } = followed();
		opened.handlers!.onopen!();
		expect(log.problem).toBeUndefined();
		send('end', failure);
		expect(log.problem).toContain('no such unit');
		// a source that fails at every try, its earlier lines sent again each time: said all along
		for (let i = 0; i < 3; i++) {
			opened.handlers!.onopen!();
			send('log', JSON.stringify('an earlier line'));
			expect(log.problem).toContain('no such unit');
			send('end', failure);
			vi.advanceTimersByTime(10 * SETTLED_MS);
			expect(log.problem).toContain('no such unit');
		}
		// regression: followed again, but silent: the error stayed until the source wrote a line
		opened.handlers!.onopen!();
		vi.advanceTimersByTime(SETTLED_MS);
		expect(log.problem).toBeUndefined();
	});

	it('takes an end that is no failure, and a malformed frame, for no problem', () => {
		const { log, stop } = followed();
		send('log', '{');
		send('end', JSON.stringify({ reason: 'ended' }));
		expect(log.problem).toBeUndefined();
		opened.handlers!.onopen!();
		stop();
		expect(vi.getTimerCount()).toBe(0);
	});
});
