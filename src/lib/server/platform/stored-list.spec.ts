import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { storedJson, storedList } from './stored-list.js';

it('reads a stored object by its schema and leaves the rest to the caller', () => {
	const schema = z.object({ a: z.number() });
	expect(storedJson(schema, '{"a":1,"b":2}', () => null)).toEqual({ a: 1 });
	expect(storedJson(schema, '{"a":"1"}', () => null)).toBeNull();
	expect(storedJson(schema, '{', () => 'damaged')).toBe('damaged');
});

describe('storedList', () => {
	it('reads a list of names', () => {
		expect(storedList('["a","b"]', () => ['x'])).toEqual(['a', 'b']);
	});
	it.each(['', '{', 'null', '{"a":1}', '[1]'])('takes %j as damaged', (text) => {
		expect(storedList(text, () => ['x'])).toEqual(['x']);
	});
});
