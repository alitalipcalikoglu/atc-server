import { describe, expect, it } from 'vitest';
import { PHP_DEFAULT, phpSupported, pickPhp } from './php.js';

const now = new Date('2026-12-28T12:00:00Z');

describe('the PHP version for what a project asks', () => {
	it.each([
		['*', PHP_DEFAULT],
		['', PHP_DEFAULT],
		['>=8.1', PHP_DEFAULT],
		['^8.2', PHP_DEFAULT],
		['^7.4 || ^8.0', PHP_DEFAULT],
		['^7.4|^8.0', PHP_DEFAULT],
		// Composer's own meaning: every later 8.x
		['~8.1', PHP_DEFAULT],
		['~8.3.0', '8.3'],
		['8.4.*', '8.4'],
		['8.2.10', null],
		['>=8.2, <8.4', '8.3'],
		['>= 8.6', '8.6'],
		// nothing newer fits: it is offered, and the form says its support has ended
		['^7.4', '7.4'],
		['^5.6', null],
		['whatever', null]
	])('%s', (constraint, version) => {
		expect(pickPhp(constraint, now)).toBe(version);
	});

	it('knows when the fixes of a version end', () => {
		expect(phpSupported('8.2', now)).toBe(true);
		expect(phpSupported('8.2', new Date('2027-01-01T12:00:00Z'))).toBe(false);
		expect(phpSupported('7.4', now)).toBe(false);
	});
});
