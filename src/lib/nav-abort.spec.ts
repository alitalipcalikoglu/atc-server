import { describe, expect, it, vi } from 'vitest';
import { leaveFor, pageOfData, trackPageData } from './nav-abort.js';

function fakeWindow() {
	const signals: AbortSignal[] = [];
	const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
		if (init?.signal) signals.push(init.signal);
		return new Promise<Response>(() => undefined);
	});
	const win = { fetch, location: { href: 'http://panel.test/', origin: 'http://panel.test' } };
	return { win: win as unknown as Window, signals, fetch };
}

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

	it('wraps fetch only once', () => {
		const { win, fetch } = fakeWindow();
		trackPageData(win);
		trackPageData(win);
		void win.fetch('/x/__data.json');
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
