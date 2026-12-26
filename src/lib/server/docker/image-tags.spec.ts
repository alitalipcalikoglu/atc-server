import { describe, expect, it } from 'vitest';
import { hubRepository, sortVersions } from './image-tags.js';

describe('image tags', () => {
	it('maps official images to the library namespace', () => {
		expect(hubRepository('postgres')).toBe('library/postgres');
		expect(hubRepository('valkey/valkey')).toBe('valkey/valkey');
	});

	it('sorts version tags newest first with a bare major above its minors', () => {
		expect(sortVersions(['16.1', '17', '16', '18', '17.2', '17', '9.6'])).toEqual([
			'18',
			'17',
			'17.2',
			'16',
			'16.1',
			'9.6'
		]);
	});
});
