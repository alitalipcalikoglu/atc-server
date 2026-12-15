import { describe, expect, it } from 'vitest';
import { matchesQuery } from './filter.js';

describe('matchesQuery', () => {
	it('matches everything on an empty or blank query', () => {
		expect(matchesQuery('', 'a')).toBe(true);
		expect(matchesQuery('   ', 'a')).toBe(true);
	});
	it('matches any field, case-insensitively, numbers included', () => {
		expect(matchesQuery('API', 'my-api', 'other')).toBe(true);
		expect(matchesQuery('40', 'app', 4000)).toBe(true);
		expect(matchesQuery('x', 'app', null, undefined)).toBe(false);
	});
});
