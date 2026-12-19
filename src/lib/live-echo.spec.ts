import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invalidate = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const events = vi.hoisted(() => {
	const handlers: Record<string, (data: string) => void> = {};
	return { handlers };
});
vi.mock('$app/navigation', () => ({ invalidate }));
vi.mock('#lib/sse-client.svelte.js', () => ({
	createSseClient: () => ({
		connected: true,
		start: (_url: unknown, opts: { events: Record<string, (data: string) => void> }) => {
			events.handlers = opts.events;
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
});
