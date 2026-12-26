import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BACKUP_TABS } from './backups.js';
import { MAIL_TABS } from './mail.js';
import { NOTIFICATION_TABS } from './notifications.js';
import { SECURITY_TABS } from './security.js';
import { SETTINGS_TAB_IDS } from './settings-tabs.js';
import { STORE_TABS } from './store.js';
import { foldText, pageItems, SEARCH_PAGES, searchItems, type SearchItem } from './search-pages.js';

const ROUTES = 'src/routes/(app)';
/** Tabs a page names in its own files: `const TABS = ['a', 'b'] as const`. */
function ownTabs(path: string): string[] | null {
	for (const file of ['+page.server.ts', '+page.svelte']) {
		const text = (() => {
			try {
				return readFileSync(`${ROUTES}${path}/${file}`, 'utf8');
			} catch {
				return '';
			}
		})();
		const list = /const TABS = \[([^\]]+)\]/.exec(text)?.[1];
		if (list) return [...list.matchAll(/'([^']+)'/g)].map((x) => x[1]);
	}
	return null;
}
const SHARED: Record<string, readonly string[]> = {
	'/backups': BACKUP_TABS,
	'/mail': MAIL_TABS,
	'/notifications': NOTIFICATION_TABS,
	'/security': SECURITY_TABS,
	'/settings': SETTINGS_TAB_IDS,
	'/store': STORE_TABS
};

describe('search pages', () => {
	it('lists every page and window of the menu and every tab it has', () => {
		const folders = readdirSync(ROUTES, { withFileTypes: true })
			.filter((d) => d.isDirectory())
			.map((d) => `/${d.name}`);
		expect(SEARCH_PAGES.map((p) => p.path).sort()).toEqual(['/', ...folders].sort());
		for (const p of SEARCH_PAGES)
			expect(Object.keys(p.tabs ?? {}), p.path).toEqual([
				...(SHARED[p.path] ?? ownTabs(p.path) ?? [])
			]);
	});

	it('names no two entries alike', () => {
		const names = pageItems().map((i) => `${i.detail} ${i.name}`);
		expect(new Set(names).size).toBe(names.length);
	});
});

describe('searchItems', () => {
	const item = (name: string, detail = ''): SearchItem => ({
		kind: 'site',
		name,
		detail,
		path: `/${name}`
	});
	const items = [
		item('Vitrin', 'shop.example.com'),
		item('İzleme'),
		item('shop'),
		item('Yedek shop')
	];
	it('ignores case and marks, Turkish ones too', () => {
		expect(foldText('İZLEME Işık Çöğüş')).toBe('izleme isik cogus');
		expect(searchItems(items, 'IZLEME').map((i) => i.name)).toEqual(['İzleme']);
	});
	it('puts names before details and needs every word', () => {
		expect(searchItems(items, 'shop').map((i) => i.name)).toEqual(['shop', 'Yedek shop', 'Vitrin']);
		expect(searchItems(items, 'vitrin example').map((i) => i.name)).toEqual(['Vitrin']);
		expect(searchItems(items, 'vitrin nope')).toEqual([]);
		expect(searchItems(items, '  ', 2)).toHaveLength(2);
	});
});
