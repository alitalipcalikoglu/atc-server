import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { claimDatabase } from '#lib/server/databases/holds.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';

vi.mock('#lib/server/databases/rows.js', () => ({
	secretsOf: () => ({ password: 'p', rootPassword: null })
}));
vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
import { dataPage, rowsQuery } from './data-view.js';

beforeEach(() => void vi.stubEnv('ATC_E2E_FAKE_STATS', '1'));
afterEach(() => void vi.unstubAllEnvs());

const row = {
	id: 'shop',
	engine: 'postgres',
	containerName: 'atc-db-shop',
	dbName: 'shop',
	dbUser: 'shop'
} as DatabaseRow;
const page = (search: string, running = true) =>
	dataPage(row, running, new URLSearchParams(search));

it('reads the filter, order and page of an address; what is wrong in it counts as not said', () => {
	const q = (search: string) => rowsQuery(new URLSearchParams(search));
	expect(q('')).toEqual({ page: 1 });
	expect(q('page=-1&op=drop&column=a&value=1')).toEqual({ page: 1 });
	expect(q('page=2&op=contains&column=a')).toEqual({ page: 2 });
	expect(q('op=null&column=a&sort=b&order=x')).toEqual({
		page: 1,
		sort: { column: 'b', order: 'asc' },
		filter: { column: 'a', op: 'null', value: '' }
	});
});

it('shows the tables, or the rows of one', async () => {
	expect((await page('')).objects?.map((o) => o.id)).toEqual(['public.customers', 'public.recent']);
	const { rows } = await page('object=public.customers&sort=id&order=desc');
	expect([rows?.total, rows?.rows[0]?.key]).toEqual([120, '["120"]']);
	expect((await page('object=public.customers&view=structure')).structure?.columns).toHaveLength(5);
});

it('says why there is nothing: stopped, not a table, or held by a restore', async () => {
	expect((await page('', false)).error).toMatch(/başlatın/);
	// the name goes into the statement as it is: anything but a name is refused before
	expect((await page('object=a.b;drop table x')).error).toMatch(/yok/);
	const release = claimDatabase('shop', 'alone');
	expect(await page('')).toMatchObject({ objects: null, error: expect.any(String) as string });
	release();
	expect((await page('')).error).toBeNull();
});
