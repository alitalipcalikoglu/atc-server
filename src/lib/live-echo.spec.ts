import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invalidate = vi.hoisted(() => vi.fn<(key: string) => Promise<void>>(() => Promise.resolve()));
const events = vi.hoisted(() => {
	const handlers: Record<string, (data: string) => void> = {};
	return { handlers, open: () => {} };
});
const invalidateAll = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('$app/navigation', () => ({ invalidate, invalidateAll }));
vi.mock('#lib/sse-client.svelte.js', () => ({
	createSseClient: () => ({
		connected: true,
		start: (
			_url: unknown,
			opts: { events: Record<string, (data: string) => void>; onopen?: () => void }
		) => {
			events.handlers = opts.events;
			events.open = () => opts.onopen?.();
			return () => undefined;
		}
	})
}));

import { live } from './live.svelte.js';
import { REFRESH } from './refresh.js';

// right after this tab reloaded for its own action, a change another session made was dropped as
// if it were the echo of that action: the page stayed stale until the next change
describe('live echo', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('document', { querySelector: () => null, activeElement: null });
		invalidate.mockClear();
		invalidateAll.mockClear();
		live.start();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('skips only the echo of its own session and reloads for anyone else', () => {
		live.refreshed();
		events.handlers.scopes(JSON.stringify({ type: 'scopes', scopes: ['sites'], self: true }));
		vi.advanceTimersByTime(400);
		expect(invalidate).not.toHaveBeenCalled();
		events.handlers.scopes(JSON.stringify({ type: 'scopes', scopes: ['sites'], self: false }));
		vi.advanceTimersByTime(400);
		expect(invalidate).toHaveBeenCalledWith(REFRESH.sites);
	});

	// a live reload replaced the page data under a form the user was filling in outside a dialog
	it('waits while a field of a form has the focus', () => {
		const field = { tagName: 'INPUT', closest: () => ({}) };
		vi.stubGlobal('document', { querySelector: () => null, activeElement: field });
		events.handlers.scopes(JSON.stringify({ type: 'scopes', scopes: ['apps'], self: false }));
		vi.advanceTimersByTime(3000);
		expect(invalidate).not.toHaveBeenCalled();
		vi.stubGlobal('document', { querySelector: () => null, activeElement: null });
		vi.advanceTimersByTime(1500);
		expect(invalidate).toHaveBeenCalledWith(REFRESH.apps);
	});

	const scopes = (list: string[], more: object = {}): void =>
		events.handlers.scopes(JSON.stringify({ type: 'scopes', scopes: list, self: false, ...more }));
	const calls = (key: string): number => invalidate.mock.calls.filter((c) => c[0] === key).length;

	// audit 2026-12-23: an app that crashed and came up every second had the page load every second
	it('keeps a growing gap between the reloads of one scope', async () => {
		for (let s = 0; s < 30; s++) {
			scopes(['uptime']);
			await vi.advanceTimersByTimeAsync(1000);
		}
		// at 0.3 s, then after gaps of 3, 6 and 12 s: four in half a minute, not thirty
		expect(calls(REFRESH.uptime)).toBe(4);
		// what waited is not lost: it loads when its gap ends
		await vi.advanceTimersByTimeAsync(30_000);
		expect(calls(REFRESH.uptime)).toBe(5);
	});

	it('starts no second load while one is on its way, and one after it', async () => {
		let done: () => void = () => {};
		invalidate.mockImplementationOnce(() => new Promise<void>((r) => (done = r)));
		scopes(['databases']);
		await vi.advanceTimersByTimeAsync(400);
		scopes(['terminal']);
		scopes(['files']);
		await vi.advanceTimersByTimeAsync(5000);
		expect(invalidate).toHaveBeenCalledTimes(1);
		done();
		await vi.advanceTimersByTimeAsync(400);
		expect(calls(REFRESH.terminal)).toBe(1);
		expect(calls(REFRESH.files)).toBe(1);
	});

	// audit 2026-12-23: the end of a job loaded the same page data two or three times
	it('loads everything once for a job that ended, whoever tells of it', async () => {
		live.jobsEnded(['j1']);
		live.jobsEnded(['j1']);
		scopes(['docker'], { jobs: ['j1'] });
		await vi.advanceTimersByTimeAsync(1000);
		expect(invalidateAll).toHaveBeenCalledTimes(1);
		expect(invalidate).not.toHaveBeenCalled();
		// the stream told first: the page's scopes load, and the job's end adds nothing
		scopes(['store'], { jobs: ['j2'] });
		await vi.advanceTimersByTimeAsync(1000);
		expect(calls(REFRESH.store)).toBe(1);
		live.jobsEnded(['j2']);
		expect(invalidateAll).toHaveBeenCalledTimes(1);
		// a job of somebody else, with another change in the same event: loaded as any change
		scopes(['security'], { jobs: undefined });
		await vi.advanceTimersByTimeAsync(1000);
		expect(calls(REFRESH.security)).toBe(1);
	});

	// audit 2026-12-23: after a gap in the stream the page stayed on its old data
	it('loads the open page again when the stream comes back, and keeps unit states until then', async () => {
		events.open();
		await vi.advanceTimersByTimeAsync(1000);
		expect(invalidate).not.toHaveBeenCalled();
		live.setUnit('caddy.service', { active: 'failed', enabled: 'enabled' });
		const page = { active: 'active', enabled: 'enabled' };
		let done: () => void = () => {};
		invalidate.mockImplementationOnce(() => new Promise<void>((r) => (done = r)));
		events.open();
		await vi.advanceTimersByTimeAsync(31_000);
		expect(calls(REFRESH.services)).toBe(1);
		expect(live.unit('caddy.service', page).active).toBe('failed');
		done();
		await vi.advanceTimersByTimeAsync(10);
		expect(live.unit('caddy.service', page).active).toBe('active');
	});
});
