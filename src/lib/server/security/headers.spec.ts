import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixedHeaders, pageCaching } from './headers.js';

describe('the headers of every answer', () => {
	// audit 2026-12-23: robots.txt allowed everything and no answer said "noindex"
	it('keep the panel out of search engines', () => {
		expect(fixedHeaders(null)['X-Robots-Tag']).toBe('noindex, nofollow');
		const robots = readFileSync('static/robots.txt', 'utf8')
			.split('\n')
			.filter((l) => l.trim() && !l.startsWith('#'));
		expect(robots).toEqual(['User-agent: *', 'Disallow: /']);
	});

	it('name HTTPS for later visits on an HTTPS answer only', () => {
		expect(fixedHeaders(null)['Strict-Transport-Security']).toBeUndefined();
		expect(fixedHeaders(0)['Strict-Transport-Security']).toBe('max-age=0');
		expect(fixedHeaders(2592000)).toMatchObject({
			'Strict-Transport-Security': 'max-age=2592000',
			'X-Content-Type-Options': 'nosniff',
			'X-Frame-Options': 'DENY'
		});
	});
});

// audit 2026-12-23: a page with secrets could be read from the browser's cache after the sign-out
describe('a page somebody signed in to see', () => {
	const html = 'text/html; charset=utf-8';
	it('is kept nowhere', () => {
		expect(pageCaching({ signedIn: true, contentType: html, cacheControl: null })).toBe(
			'private, no-store'
		);
	});
	it('leaves the sign-in page, other kinds of answers and what names its own caching alone', () => {
		expect(pageCaching({ signedIn: false, contentType: html, cacheControl: null })).toBeNull();
		expect(
			pageCaching({ signedIn: true, contentType: 'application/json', cacheControl: null })
		).toBeNull();
		expect(pageCaching({ signedIn: true, contentType: null, cacheControl: null })).toBeNull();
		expect(pageCaching({ signedIn: true, contentType: html, cacheControl: 'no-cache' })).toBeNull();
	});
});
