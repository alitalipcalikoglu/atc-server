import { globSync, readFileSync } from 'node:fs';
// regression: lists of hundreds of records were drawn in one go
import { describe, expect, it } from 'vitest';
import { PAGE_SIZE, pageOf, pageWanted } from './paging.js';

describe('pages of a list', () => {
	const units = Array.from({ length: 500 }, (_, i) => `unit-${i + 1}.service`);

	it('shows one page of a long list and counts them all', () => {
		const first = pageOf(units, 1);
		expect(first.rows).toHaveLength(PAGE_SIZE);
		expect(first).toMatchObject({ page: 1, pages: 20, total: 500 });
		expect(pageOf(units, 20).rows.at(-1)).toBe('unit-500.service');
		// a list that got shorter while a late page was open: the nearest page there is
		expect(pageOf(units.slice(0, 30), 7)).toMatchObject({ page: 2, pages: 2 });
		// a list that pages itself is drawn whole
		expect(pageOf(units, 3, Infinity)).toMatchObject({ page: 1, pages: 1, total: 500 });
		expect(pageOf(units, 3, Infinity).rows).toHaveLength(500);
	});

	it('finds a record of a later page with the search, which starts on the first page', () => {
		const found = units.filter((u) => u.includes('unit-251.'));
		expect(pageOf(found, pageWanted({ page: 6, query: '' }, 'unit-251.')).rows).toEqual([
			'unit-251.service'
		]);
		expect(pageWanted({ page: 6, query: 'nginx' }, 'nginx')).toBe(6);
	});
});

// regression: the audit log came fifty rows a page and the table split those into pages of its own:
// two rows of page buttons, one under the other
it('leaves the paging to a list that pages itself', () => {
	const twice = globSync('src/**/*.svelte').filter((file) => {
		const text = readFileSync(file, 'utf8');
		return (
			/<(ListPagination|LoadMore)\b/.test(text) &&
			text.includes('<RecordTable') &&
			!file.endsWith('/RecordTable.svelte') &&
			!text.includes('pageSize={Infinity}')
		);
	});
	expect(twice).toEqual([]);
});
