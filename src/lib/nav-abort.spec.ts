import { describe, expect, it, vi } from 'vitest';
import { leaveFor, pageOfData, trackPageData, UNLOAD_MS } from './nav-abort.js';

function fakeWindow() {
	const signals: AbortSignal[] = [];
	const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
		if (init?.signal) signals.push(init.signal);
		return new Promise<Response>(() => undefined);
	});
	const heard: Record<string, () => void> = {};
	const addEventListener = (name: string, fn: () => void) => void (heard[name] = fn);
	const win = {
		fetch,
		addEventListener,
		location: { href: 'http://panel.test/', origin: 'http://panel.test' }
	};
	return { win: win as unknown as Window, signals, fetch, heard };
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
		// a refresh of the page shown says "nothing new": a redirect led back to it, when the refresh had
		// started after the click on a link
		win.location.href = 'http://panel.test/backups?tab=snapshots';
		const refresh = win.fetch('/backups/__data.json?tab=snapshots&x-sveltekit-invalidated=001');
		leaveFor('/backups/restores/7');
		expect(await (await refresh).text()).toBe('{"type":"data","nodes":[]}\n');
		// One that failed by itself is a failure, right after another was given up as well (review
		// 2026-12-25: for two seconds any TypeError was taken for the request given up)
		fetch.mockRejectedValue(new TypeError('Failed to fetch'));
		await expect(win.fetch('/backups/__data.json')).rejects.toThrow('Failed to fetch');
	});

	// found by the phone tests in WebKit (2026-12-25): a refresh cut by a reload loaded the old page
	// over the new one, with "TypeError: Load failed" in the console
	it('holds a failure back while the document is left, and tells it when that stays', async () => {
		vi.useFakeTimers();
		try {
			const { win, fetch, heard } = fakeWindow();
			fetch.mockRejectedValue(new TypeError('Load failed'));
			trackPageData(win);
			heard.beforeunload();
			const told = vi.fn();
			win.fetch('/apps/7/__data.json').catch(told);
			await vi.advanceTimersByTimeAsync(UNLOAD_MS - 1);
			expect(told).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(told).toHaveBeenCalledWith(new TypeError('Load failed'));
			// and at once from then on
			await expect(win.fetch('/apps/7/__data.json')).rejects.toThrow('Load failed');
		} finally {
			vi.useRealTimers();
		}
	});

	it('wraps fetch only once', () => {
		const { win, fetch } = fakeWindow();
		trackPageData(win);
		trackPageData(win);
		void win.fetch('/x/__data.json');
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
