import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimDatabase } from '#lib/server/databases/holds.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';

vi.mock('#lib/server/databases/rows.js', () => ({
	secretsOf: () => ({ password: 'p', rootPassword: null })
}));
vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
import type { AgentLike } from '#lib/server/agent/client.js';
import { standInAgent } from '#lib/server/agent/stand-ins-testing.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { dataPage, exportRows, EXPORTS_AT_ONCE, rowsQuery, withData } from './data-view.js';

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
	expect([rows?.total, rows?.rows[0]?.key]).toEqual([120, '["120","16400"]']);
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

it('writes over nothing an app has changed since the row was shown', async () => {
	const change = (was: Record<string, string>) =>
		withData(row, (d) => d.update('public.customers', '["3","16400"]', { name: 'Yeni' }, was));
	const shown = await withData(row, (d) => d.row('public.customers', '["3","16400"]'));
	await expect(change({ name: 'başka' })).rejects.toThrow(/pencere açıldıktan/);
	await expect(change({})).rejects.toThrow(/pencere açıldıktan/);
	await change({ name: shown.find((f) => f.name === 'name')!.value! });
	const now = await withData(row, (d) => d.row('public.customers', '["3","16400"]'));
	expect(now.find((f) => f.name === 'name')!.value).toBe('Yeni');
});

describe('an export', () => {
	/** An agent whose exports write until they are let go; the others answer as the stand-in does. */
	const slow = () => {
		const calls: [string, Record<string, unknown>][] = [];
		const ends: ((fails?: Error) => void)[] = [];
		const a = {
			call: (op: string, params: Record<string, unknown>, opts: object) => {
				calls.push([op, params]);
				if (op === 'docker.exec' && params.stdoutFile)
					return new Promise((ok, no) =>
						ends.push((e) => (e ? no(e) : ok({ ok: true, exitCode: 0, bytes: 0 })))
					);
				return op.startsWith('fs.')
					? Promise.resolve({ ok: true })
					: standInAgent.call(op as never, params as never, opts);
			}
		} as unknown as AgentLike;
		return { a, calls, ends };
	};
	const go = (a: AgentLike) => exportRows(row, 'public.customers', { page: 1 }, 'csv', a);

	// regression: the database was let go before the first row was written, and two exports that
	// began together removed each other's files
	it('holds its database until the file is whole, and removes no file of another', async () => {
		const { a, calls, ends } = slow();
		const all = [go(a), go(a)];
		await vi.waitFor(() => expect(ends).toHaveLength(EXPORTS_AT_ONCE));
		await expect(go(a)).rejects.toThrow(/başka dışa aktarmalar/);
		expect(() => claimDatabase('shop', 'alone')).toThrow();
		const removed = () => calls.filter(([op, p]) => op === 'fs.delete' && p.recursive);
		expect(removed().length).toBeLessThanOrEqual(1);
		ends.forEach((end) => end(new AgentError('exec_failed', 'x', { full: true })));
		for (const one of all) await expect(one).rejects.toThrow(/sınırını aştı/);
		claimDatabase('shop', 'alone')();
		// their places are free again
		const next = go(a);
		await vi.waitFor(() => expect(ends).toHaveLength(EXPORTS_AT_ONCE + 1));
		ends.at(-1)!(new AgentError('exec_failed', 'gone'));
		await expect(next).rejects.toThrow('gone');
		expect(removed().length).toBeLessThanOrEqual(1);
	});
});
