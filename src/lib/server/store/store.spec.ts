import { beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import { STORE_PAGE_SIZE, templateSchema, type StoreTemplate } from '#lib/store.js';
import { builtinTemplates, findTemplate, searchStore } from '#lib/server/store/templates.js';
import { removeOwnTemplate, saveOwnTemplate } from './sources.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
beforeEach(() => {
	db = testDb();
});

const tpl = (over: Partial<StoreTemplate> = {}): StoreTemplate =>
	templateSchema.parse({
		id: 'demo',
		name: 'Demo',
		description: 'A demo app.',
		category: 'other',
		version: '1.0.0',
		fields: [
			{ key: 'ADMIN_PASSWORD', label: 'Password', type: 'password', generate: true },
			{ key: 'ADMIN_USER', label: 'User', type: 'text', required: true, default: 'admin' }
		],
		web: { service: 'web', port: 80 },
		compose: 'services:\n  web:\n    image: nginx:1\n',
		...over
	});

describe('store listing', () => {
	it('searches, filters and pages on the server, sending one page only', () => {
		for (let i = 0; i < 40; i++)
			saveOwnTemplate(tpl({ id: `own-${i}`, name: `Own ${i}`, category: 'other' }), null, db);
		const all = builtinTemplates().length + 40;
		const first = searchStore('tr', { q: '', category: null, page: 1 }, db);
		expect(first).toMatchObject({ all, total: all, page: 1 });
		expect(first.items).toHaveLength(STORE_PAGE_SIZE);
		expect(first.pages).toBe(Math.ceil(all / STORE_PAGE_SIZE));
		const last = searchStore('tr', { q: '', category: null, page: 999 }, db);
		expect(last.page).toBe(first.pages); // past the end shows the last page
		const other = searchStore('tr', { q: '', category: 'other', page: 1 }, db);
		expect(other.items.every((i) => i.category === 'other')).toBe(true);
		expect(other.total).toBeGreaterThanOrEqual(40);
		const hit = searchStore('tr', { q: 'GHOST', category: null, page: 1 }, db);
		expect(hit.items.map((i) => i.id)).toEqual(['ghost']);
		expect(hit.categories).toContain('other');
		expect(searchStore('tr', { q: 'nothing-like-this', category: null, page: 1 }, db).total).toBe(
			0
		);
	});

	it('finds one template by reference and sees changes to the sources at once', () => {
		expect(findTemplate('builtin/ghost', db)?.template.name).toBe('Ghost');
		expect(findTemplate('custom/mine', db)).toBeUndefined();
		saveOwnTemplate(tpl({ id: 'mine' }), null, db);
		expect(findTemplate('custom/mine', db)?.template.id).toBe('mine');
		removeOwnTemplate('mine', db);
		expect(findTemplate('custom/mine', db)).toBeUndefined();
	});
});
