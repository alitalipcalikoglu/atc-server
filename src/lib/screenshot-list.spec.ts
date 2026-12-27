import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHOTS } from '../../scripts/screenshots/shots.mjs';
import { SEARCH_PAGES } from './search-pages.js';

const addresses = SHOTS.map(([, , path]) => new URL(String(path), 'http://panel.test'));
const photographed = (path: string, tab: string): boolean =>
	addresses.some((a) => a.pathname === path && a.searchParams.get('tab') === tab);

/** Pages of one record, with the sample one that is photographed. */
const DETAILS = {
	'/apps/[id]': '/apps/blog',
	'/databases/[id]': '/databases/blog-verisi',
	'/docker/[id]': '/docker/vitrin-web-1',
	'/sites/[id]': '/sites/tanitim'
};

describe('list of screenshots', () => {
	// SEARCH_PAGES is held to the tabs of the pages by its own test. The first tab is the page itself.
	it('has every tab of every page', () => {
		const missing = SEARCH_PAGES.flatMap((p) =>
			Object.keys(p.tabs ?? {})
				.slice(1)
				.filter((tab) => !photographed(p.path, tab))
				.map((tab) => `${p.path}?tab=${tab}`)
		);
		expect(missing).toEqual([]);
	});

	it('has every tab of a record', () => {
		const missing = Object.entries(DETAILS).flatMap(([route, sample]) => {
			const page = readFileSync(`src/routes/(app)${route}/+page.server.ts`, 'utf8');
			const tabs = /const TABS = \[([^\]]+)\]/.exec(page)?.[1] ?? '';
			const names = [...tabs.matchAll(/'([^']+)'/g)].map((x) => x[1]);
			expect(names.length, route).toBeGreaterThan(1);
			return names
				.slice(1)
				.filter((tab) => !photographed(sample, tab))
				.map((tab) => `${sample}?tab=${tab}`);
		});
		expect(missing).toEqual([]);
	});
});
