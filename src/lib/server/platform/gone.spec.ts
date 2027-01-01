import { expect, it } from 'vitest';
import { goneTo } from './gone.js';

const sentTo = (list: `/${string}`): unknown => {
	try {
		return goneTo(list);
	} catch (e) {
		return (e as { location: string }).location;
	}
};

// regression: a list with a tab in its address got a second `?`, and another tab opened
it('sends to the list, its tab kept', () => {
	expect(sentTo('/databases')).toBe('/databases?gone=1');
	expect(sentTo('/docker?tab=stacks')).toBe('/docker?tab=stacks&gone=1');
});
