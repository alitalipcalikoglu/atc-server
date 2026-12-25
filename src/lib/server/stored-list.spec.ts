import { describe, expect, it } from 'vitest';
import { storedList } from './stored-list.js';

describe('storedList', () => {
	it('reads a list of names', () => {
		expect(storedList('["a","b"]', () => ['x'])).toEqual(['a', 'b']);
	});
	it.each(['', '{', 'null', '{"a":1}', '[1]'])('takes %j as damaged', (text) => {
		expect(storedList(text, () => ['x'])).toEqual(['x']);
	});
});
