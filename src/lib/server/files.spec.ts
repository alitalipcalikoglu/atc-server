import { describe, expect, it } from 'vitest';
import { contentDisposition, mimeFor, uploadQuery } from './files.js';

describe('file helpers', () => {
	it('builds a content-disposition with an ascii fallback and utf-8 name', () => {
		expect(contentDisposition('/srv/rapor ğü.pdf')).toBe(
			`attachment; filename="rapor __.pdf"; filename*=UTF-8''rapor%20%C4%9F%C3%BC.pdf`
		);
		expect(contentDisposition('/x/a"b.txt', true)).toContain('inline; filename="a_b.txt"');
	});
	it('guesses a mime type by extension', () => {
		expect(mimeFor('/a/b.JSON')).toBe('application/json');
		expect(mimeFor('/a/b.bin')).toBe('application/octet-stream');
	});
	it('parses the upload query', () => {
		expect(uploadQuery.parse({ path: '/srv/x', overwrite: '1' })).toEqual({
			path: '/srv/x',
			overwrite: true
		});
		expect(uploadQuery.safeParse({ path: 'relative' }).success).toBe(false);
	});
});
