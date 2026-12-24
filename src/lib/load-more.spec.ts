// audit 2026-12-23: a page that could not be had was asked for again without end
import { describe, expect, it } from 'vitest';
import { asksByItself, pageCame } from './load-more.js';

describe('the end of a paged list', () => {
	it('takes a page that answered false or failed as one that did not come', async () => {
		expect(await pageCame(() => Promise.resolve())).toBe(true);
		expect(await pageCame(() => Promise.resolve(true))).toBe(true);
		expect(await pageCame(() => Promise.resolve(false))).toBe(false);
		expect(await pageCame(() => Promise.reject(new Error('fetch failed')))).toBe(false);
	});

	it('does not ask by itself again after a page that did not come', () => {
		expect(asksByItself({ more: true, busy: false, failed: false })).toBe(true);
		expect(asksByItself({ more: true, busy: true, failed: false })).toBe(false);
		expect(asksByItself({ more: true, busy: false, failed: true })).toBe(false);
		expect(asksByItself({ more: false, busy: false, failed: false })).toBe(false);
	});
});
