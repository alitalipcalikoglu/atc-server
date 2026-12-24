// audit 2026-12-23: a list's search was lost on reload, on the way back and in a shared link
import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/state', () => ({ page: { url: new URL('http://panel/docker?tab=images&q=nginx') } }));

import { addressQuery, withQuery } from './address-query.js';

describe('a list search kept in the address', () => {
	it('starts from the address', () => {
		expect(addressQuery()).toBe('nginx');
	});

	it('writes the query beside what the address already carries', () => {
		expect(withQuery('http://panel/docker?tab=images', 'ngi nx ')).toBe(
			'/docker?tab=images&q=ngi+nx'
		);
		expect(withQuery('http://panel/docker?tab=images&q=a#top', 'b')).toBe(
			'/docker?tab=images&q=b#top'
		);
	});

	it('takes an emptied search out of the address and leaves an unchanged one alone', () => {
		expect(withQuery('http://panel/docker?tab=images&q=a', '  ')).toBe('/docker?tab=images');
		expect(withQuery('http://panel/docker?tab=images&q=a', 'a')).toBeNull();
		expect(withQuery('http://panel/docker', '')).toBeNull();
	});
});
