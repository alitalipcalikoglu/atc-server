import { describe, expect, it, vi } from 'vitest';
import { givenUp, leaveFor, pageOfData, trackPageData } from './nav-abort.js';

function fakeWindow() {
	const signals: AbortSignal[] = [];
	const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
		if (init?.signal) signals.push(init.signal);
		return new Promise<Response>(() => undefined);
	});
	const win = { fetch, location: { href: 'http://panel.test/', origin: 'http://panel.test' } };
	return { win: win as unknown as Window, signals, fetch };
}

// found by the phone tests in WebKit (2026-12-25): "TypeError: Load failed" in the console for a
// page left while its data was still coming in
describe('the error of a request given up', () => {
	it('is an abort, or in WebKit a failed load right after page data was given up', () => {
		const failed = new TypeError('Load failed');
		expect(givenUp(new DOMException('gone', 'AbortError'))).toBe(true);
		// nothing was given up: a failed load is an error
		expect(givenUp(failed)).toBe(false);
		const { win } = fakeWindow();
		trackPageData(win);
		void win.fetch('/services/__data.json');
		expect(leaveFor('/docker')).toBe(1);
		expect(givenUp(failed)).toBe(true);
		expect(givenUp(new Error('something else'))).toBe(false);
		// long after: an error again
		expect(givenUp(failed, Date.now() + 5000)).toBe(false);
	});
});

describe('page data given up on navigation', () => {
	it('knows the page a data request loads', () => {
		expect(pageOfData(new URL('http://p/services/__data.json?x-sveltekit-invalidated=1'))).toBe(
			'/services'
		);
		expect(pageOfData(new URL('http://p/__data.json'))).toBe('/');
		expect(pageOfData(new URL('http://p/api/live'))).toBeNull();
	});

	it('cancels the data of other pages, keeps the one being opened and every other request', () => {
		const { win, signals } = fakeWindow();
		trackPageData(win);
		void win.fetch('/services/__data.json');
		void win.fetch('/docker/__data.json');
		void win.fetch('/api/live');
		void win.fetch('/services/__data.json', { method: 'POST' });
		expect(signals).toHaveLength(2);
		expect(leaveFor('/docker')).toBe(1);
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
	});

	// found by CI 2026-12-25: SvelteKit loaded the page that had been left over the one gone to
	it('answers a request given up with its own page, never with a failure', async () => {
		const { win, fetch } = fakeWindow();
		fetch.mockImplementation(
			(_input, init) =>
				new Promise((_, fail) =>
					init?.signal?.addEventListener('abort', () => fail(new TypeError('Load failed')))
				)
		);
		trackPageData(win);
		const left = win.fetch('/backups/__data.json?tab=snapshots&x-sveltekit-invalidated=001');
		leaveFor('/backups/restores/7');
		const answer = await left;
		expect(answer.ok).toBe(true);
		expect(await answer.text()).toBe('{"type":"redirect","location":"/backups?tab=snapshots"}\n');
		// one that failed by itself is a failure
		fetch.mockRejectedValue(new TypeError('Failed to fetch'));
		await expect(win.fetch('/backups/__data.json')).rejects.toThrow('Failed to fetch');
	});

	it('wraps fetch only once', () => {
		const { win, fetch } = fakeWindow();
		trackPageData(win);
		trackPageData(win);
		void win.fetch('/x/__data.json');
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
