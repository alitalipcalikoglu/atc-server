import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyVisible, whenVisible } from './visible.js';

/** A document whose visibility the test switches. */
const doc = new (class extends EventTarget {
	hidden = false;
	set(hidden: boolean) {
		this.hidden = hidden;
		this.dispatchEvent(new Event('visibilitychange'));
	}
})();

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('document', doc);
	doc.hidden = false;
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

// regression (user report): background tabs kept polling and kept their live streams open
describe('background tabs', () => {
	it('pause timers while hidden and catch up once when shown', () => {
		const fn = vi.fn();
		const stop = everyVisible(fn, 1000);
		vi.advanceTimersByTime(3000);
		expect(fn).toHaveBeenCalledTimes(3);
		doc.set(true);
		vi.advanceTimersByTime(60_000);
		expect(fn).toHaveBeenCalledTimes(3);
		doc.set(false);
		expect(fn).toHaveBeenCalledTimes(4);
		vi.advanceTimersByTime(1000);
		expect(fn).toHaveBeenCalledTimes(5);
		stop();
		vi.advanceTimersByTime(5000);
		expect(fn).toHaveBeenCalledTimes(5);
	});

	it('close a stream only after the grace and open it again when shown', () => {
		const hidden = vi.fn();
		const shown = vi.fn();
		const stop = whenVisible(hidden, shown, 30_000);
		doc.set(true);
		vi.advanceTimersByTime(10_000);
		doc.set(false);
		expect(hidden).not.toHaveBeenCalled();
		expect(shown).not.toHaveBeenCalled();
		doc.set(true);
		vi.advanceTimersByTime(30_000);
		expect(hidden).toHaveBeenCalledTimes(1);
		doc.set(false);
		expect(shown).toHaveBeenCalledTimes(1);
		stop();
	});
});
