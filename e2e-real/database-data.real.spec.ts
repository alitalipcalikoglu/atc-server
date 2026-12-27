// The data view on real database servers: what is listed, read, written and refused, with values
// that are easy to get wrong (quotes, line ends, nulls, large numbers, bytes). The agent's
// operations run from this checkout in this process. Root only; everything it makes is removed.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return { config: configOf(actual.config, state) };
});

import type { AgentLike } from '#lib/server/agent/client.js';
import type { RowsQuery, Values } from '#lib/db-data.js';
import { provisionDatabase } from '#lib/server/databases/containers.js';
import { dataOf } from '#lib/server/databases/data/index.js';
import type { DataSource } from '#lib/server/databases/data/types.js';
import { createDatabase, databaseInput } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { follow } from '#lib/server/platform/jobs.js';
import { checkoutAgent, docker, needs } from './lib.js';

const ready = process.getuid?.() === 0;
needs(ready, 'database-data.real: skipped, it needs root');

const PREFIX = 'atc-real-dbd';
const ODD = 'a\'b"c\\d\r\n<e>&amp;\tç😀, `x` :y $1';
const LARGE = '9007199254740993';
const first: RowsQuery = { page: 1 };

describe.skipIf(!ready)('the data view', () => {
	let agent: AgentLike;
	const db = createDb(':memory:');
	let port = 5970;
	const made: DatabaseRow[] = [];
	const make = async (engine: string, version: string): Promise<[DatabaseRow, DataSource]> => {
		const row = {
			...createDatabase(
				databaseInput.parse({ name: `${PREFIX} ${engine} ${version}`, engine, version }),
				db
			),
			port: port++,
			made: true
		};
		made.push(row);
		await follow(provisionDatabase(row, { db, agent }), () => undefined);
		return [row, dataOf(row, agent)];
	};
	const drop = (row: DatabaseRow) => {
		docker('rm', '-f', row.containerName);
		docker('volume', 'rm', '-f', row.volume);
	};
	/** What an export writes. */
	const exported = async (
		row: DatabaseRow,
		data: DataSource,
		object: string,
		format: 'csv' | 'json',
		q = first
	): Promise<string> => {
		const job = (await data.exportJob(object, q, format))!;
		const file = join(state.dataDir, 'export');
		const r = await agent.call('docker.exec', {
			id: row.containerName,
			...job,
			stdoutFile: file,
			timeoutMs: 60_000
		});
		expect(r.exitCode).toBe(0);
		return readFileSync(file, 'utf8');
	};

	beforeAll(async () => {
		agent = await checkoutAgent();
		state.appKey = Buffer.alloc(32, 5).toString('base64');
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-real-dbd-'));
		runMigrations(db);
	});
	afterAll(() => {
		made.forEach(drop);
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	describe.each([
		['postgres', '18'],
		['mysql', '9'],
		['mariadb', '11.4']
	])('%s %s', (engine, version) => {
		let row: DatabaseRow;
		let data: DataSource;
		const pg = engine === 'postgres';
		const id = pg ? 'public.item' : 'item';
		const change = (text: string) => data.query(null, text, true);
		beforeAll(async () => {
			[row, data] = await make(engine, version);
			await change(
				pg
					? 'create table item (id bigint primary key, name text, body text, raw bytea, n int not null default 7, twice int generated always as (n * 2) stored)'
					: 'create table item (id bigint primary key, name varchar(200), body text, raw blob, n int not null default 7, twice int generated always as (n * 2) stored)'
			);
			await change('create table bare (a int)');
			await change('create view seen as select id, name from item');
		}, 180_000);
		afterAll(() => drop(row));

		it('lists tables and views and says how a table is made', async () => {
			const objects = await data.objects();
			expect(objects.map((o) => [o.name, o.kind])).toEqual([
				['bare', 'table'],
				['item', 'table'],
				['seen', 'view']
			]);
			expect(objects[1].id).toBe(id);
			const s = await data.structure(id);
			expect(s.columns.map((c) => [c.name, c.key, c.nullable, c.generated])).toEqual([
				['id', true, false, false],
				['name', false, true, false],
				['body', false, true, false],
				['raw', false, true, false],
				['n', false, false, false],
				['twice', false, true, true]
			]);
			expect(s.indexes).toHaveLength(1);
			expect(s.indexes[0]).toMatchObject({ unique: true });
		});

		it('writes and reads back a value exactly, and keeps a null apart from a text', async () => {
			await data.insert(id, { id: LARGE, name: ODD, body: '' });
			await data.insert(id, { id: '9007199254740992', name: 'NULL', body: null });
			const page = await data.rows(id, first);
			expect(page.total).toBe(2);
			expect(page.rows.map((r) => r.cells)).toEqual([
				['9007199254740992', 'NULL', null, null, '7', '14'],
				[LARGE, ODD, '', null, '7', '14']
			]);
			const fields = await data.row(id, page.rows[1].key);
			expect(fields.find((f) => f.name === 'name')).toMatchObject({ value: ODD, editable: true });
			expect(fields.find((f) => f.name === 'twice')!.editable).toBe(false);
			// two keys that are the same as a floating point number: only the one that is meant changes
			const key = page.rows[1].key!;
			const raw = pg ? '\\x00ff41' : '00FF41';
			await data.update(id, key, { n: '1', raw }, { n: '7', raw: null });
			// regression: what an app wrote while the window was open was written over
			for (const was of [{ n: '7' }, { n: null }, {}] as Values[])
				await expect(data.update(id, key, { n: '9' }, was)).rejects.toThrow(/pencere açıldıktan/);
			await expect(
				data.update(id, key, { name: 'x' }, { name: ODD.replace('A', 'a').toUpperCase() })
			).rejects.toThrow(/pencere açıldıktan/);
			await data.update(id, key, { name: 'x', raw }, { name: ODD, raw });
			await data.update(id, key, { name: ODD, body: null }, { name: 'x', body: '' });
			await data.update(id, key, { body: '' }, { body: null });
			const after = await data.rows(id, first);
			expect(after.rows.map((r) => r.cells[4])).toEqual(['7', '1']);
			expect(after.rows[1].cells[3]).toBe(pg ? '\\x00ff41' : '00FF41');
			await expect(data.update(id, '["5"]', { n: '1' }, { n: '7' })).rejects.toThrow(/artık yok/);
			await expect(data.update(id, page.rows[0].key!, { twice: '1' }, {})).rejects.toThrow(
				/kendisi doldurur/
			);
			await data.remove(id, page.rows[0].key!);
			expect((await data.rows(id, first)).total).toBe(1);
		});

		it('sorts, filters and pages; a table without a key is only read', async () => {
			await change(
				pg
					? "insert into item (id, name, n) select g, 'row ' || g, g % 3 from generate_series(1, 120) g"
					: "insert into item (id, name, n) with recursive g(i) as (select 1 union all select i + 1 from g where i < 120) select i, concat('row ', i), i % 3 from g"
			);
			const second = await data.rows(id, { page: 2, sort: { column: 'n', order: 'desc' } });
			expect(second.total).toBe(121);
			expect(second.rows).toHaveLength(50);
			const some = (op: 'contains' | 'eq' | 'null', column: string, value = '') =>
				data.rows(id, { page: 1, filter: { op, column, value } }).then((r) => r.total);
			expect(await some('contains', 'name', 'ROW 11')).toBe(11);
			expect(await some('contains', 'name', '%')).toBe(0);
			expect(await some('contains', 'name', `'b"c\\D`)).toBe(1);
			expect(await some('eq', 'id', '12')).toBe(1);
			expect(await some('null', 'body')).toBe(120);
			await expect(some('eq', 'nope', '1')).rejects.toThrow(/nope/);
			await change('insert into bare values (1)');
			const bare = await data.rows(pg ? 'public.bare' : 'bare', first);
			expect(bare.rows).toEqual([{ cells: ['1'], key: null }]);
			await expect(data.rows(pg ? 'public.none' : 'none', first)).rejects.toThrow(/yok/);
			await expect(data.rows('item; drop table item', first)).rejects.toThrow();
		});

		it('runs one statement; without leave to change nothing is changed', async () => {
			const r = await data.query(null, `select 'a' as x, null as y, ';' as z -- end`, false);
			expect(r).toMatchObject({ columns: ['x', 'y', 'z'], rows: [['a', null, ';']], cut: false });
			await expect(data.query(null, 'delete from item', false)).rejects.toThrow(/izin ver/);
			await expect(data.query(null, 'select 1; delete from item', false)).rejects.toThrow(
				/tek bir/
			);
			// begins like a question, writes all the same: the server refuses it
			if (pg)
				await expect(
					data.query(null, 'with x as (delete from item returning id) select * from x', false)
				).rejects.toThrow(/read-only/);
			await expect(data.query(null, 'select nope', false)).rejects.toThrow(/nope/);
			expect((await data.rows(id, first)).total).toBe(121);
			const all = await data.query(null, 'select a.id from item a, item b', false);
			expect([all.rows.length, all.cut]).toEqual([500, true]);
			expect(await change('update item set n = 5 where id <= 3')).toMatchObject({ changed: 3 });
			expect(await change('create table other (a int)')).toMatchObject({ changed: null });
			if (pg)
				expect(
					await change("update item set n = 6 where id = 1 returning id, 'UPDATE 9'")
				).toMatchObject({ columns: ['id', '?column?'], rows: [['1', 'UPDATE 9']], changed: 1 });
			else {
				await change(
					'create trigger t before insert on other for each row begin set new.a = 1; set new.a = new.a + 1; end'
				);
				await change('insert into other values (9)');
				expect((await data.query(null, 'select a from other', false)).rows).toEqual([['2']]);
			}
		});

		// regression: sorted by the first column of the answer, which was called `c0` as well; and a
		// table that inherits had its row of the same key changed with the one that was meant
		it('takes columns called like its own, and the row that was meant', async () => {
			const odd = pg ? 'public.odd' : 'odd';
			await change(
				`create table odd (z int primary key, c0 int, k0 int, ${pg ? 'doc json' : 'doc json, flags bit(9)'})`
			);
			await change('insert into odd (z, c0, k0) values (1, 30, 5), (2, 20, 6), (3, 10, 7)');
			const by = async (column: string) =>
				(await data.rows(odd, { page: 1, sort: { column, order: 'asc' } })).rows.map(
					(r) => r.cells[0]
				);
			expect(await by('c0')).toEqual(['3', '2', '1']);
			expect(await by('k0')).toEqual(['1', '2', '3']);
			await data.update(
				odd,
				(await data.rows(odd, first)).rows[0].key!,
				{ doc: '{\n"a": 1\n}' },
				{
					doc: null
				}
			);
			const lines = (await exported(row, data, odd, 'json')).trim().split('\n');
			expect(lines).toHaveLength(3);
			expect(lines.map((l) => (JSON.parse(l) as { z: number }).z)).toEqual([1, 2, 3]);
			if (pg) {
				await change('create table child (primary key (z)) inherits (odd)');
				await change('insert into child (z, c0) values (1, 99)');
				const mine = (await data.rows(odd, first)).rows.filter((r) => r.cells[0] === '1');
				expect(mine).toHaveLength(2);
				const of = mine.find((r) => r.cells[1] === '99')!;
				await data.update(odd, of.key!, { c0: '98' }, { c0: '99' });
				expect(await by('c0')).toEqual(['3', '2', '1', '1']);
				await data.remove(odd, mine.find((r) => r.cells[1] === '30')!.key!);
				expect((await data.rows('public.child', first)).total).toBe(1);
				await change('drop table child');
			} else {
				const key = (await data.rows(odd, first)).rows[1].key!;
				await data.update(odd, key, { flags: '257' }, { flags: null });
				await data.update(odd, key, { flags: '5' }, { flags: '257' });
				expect((await data.rows(odd, first)).rows[1].cells[4]).toBe('5');
				expect(
					(await data.rows(odd, { page: 1, filter: { op: 'eq', column: 'flags', value: '5' } }))
						.total
				).toBe(1);
				await expect(data.update(odd, key, { flags: 'x' }, { flags: '5' })).rejects.toThrow(/bit/);
			}
			await change('drop table odd');
		});

		it('writes a table to a file', async () => {
			await change(`delete from item where id < 1000`);
			const csv = await exported(row, data, id, 'csv');
			expect(csv).toBe(
				`"id","name","body","raw","n","twice"\n"${LARGE}","${ODD.replaceAll('"', '""')}","","${pg ? '\\x00ff41' : '00FF41'}","1","2"\n`
			);
			const json = JSON.parse(await exported(row, data, id, 'json')) as { name: string };
			expect(json.name).toBe(ODD);
			// a file that gets too large is ended, in the container too
			const endless = agent.call('docker.exec', {
				id: row.containerName,
				cmd: ['sh', '-c', 'yes atc-endless'],
				env: [],
				stdoutFile: join(state.dataDir, 'endless'),
				stdoutMax: 1_000_000,
				timeoutMs: 60_000
			});
			await expect(endless).rejects.toMatchObject({ detail: { full: true } });
			expect(docker('top', row.containerName)).not.toContain('atc-endless');
		});
	});

	it('mongodb 9.0: documents keep their types', async () => {
		const [row, data] = await make('mongodb', '9.0');
		await data.query(
			null,
			'{"insert":"c","documents":[{"_id":1,"l":{"$numberLong":"9007199254740993"},"s":"x","at":{"$date":"2026-01-02T03:04:05Z"},"n":1.5}]}',
			true
		);
		await data.insert('c', { document: `{"_id": 2, "s": ${JSON.stringify(ODD)}}` });
		expect(await data.objects()).toMatchObject([{ id: 'c', kind: 'collection', rows: 2 }]);
		const page = await data.rows('c', { page: 1, sort: { column: '_id', order: 'desc' } });
		expect([page.total, page.rows[0].cells[0]]).toEqual([2, '2']);
		const key = page.rows[1].key!;
		const [field] = await data.row('c', key);
		expect(field.value).toContain('9007199254740993');
		// somebody else writes a field in between: it stays
		await data.query(
			null,
			'{"update":"c","updates":[{"q":{"_id":1},"u":{"$set":{"other":1}}}]}',
			true
		);
		await data.update(
			'c',
			key,
			{ document: field.value!.replace('"x"', '"y"') },
			{ document: field.value }
		);
		const whole = async () =>
			JSON.parse((await data.row('c', key))[0].value!) as Record<string, unknown>;
		const now = await whole();
		expect(now).toEqual({
			_id: 1,
			l: { $numberLong: LARGE },
			s: 'y',
			at: { $date: '2026-01-02T03:04:05Z' },
			n: 1.5,
			other: 1
		});
		// the window still shows the old value of a field somebody else has changed since
		const change = (before: object, after: object) =>
			data.update(
				'c',
				key,
				{ document: JSON.stringify(after) },
				{ document: JSON.stringify(before) }
			);
		await expect(change({ _id: 1, s: 'x' }, { _id: 1, s: 'z' })).rejects.toThrow(/pencere/);
		await expect(change({ _id: 1 }, { _id: 1, other: 2 })).rejects.toThrow(/pencere/);
		// regression: a name with a dot or a dollar sign had the whole document written over
		await change({ _id: 1 }, { _id: 1, 'a.b': { $numberLong: LARGE }, $c: '$s' });
		expect(await whole()).toEqual({ ...now, 'a.b': { $numberLong: LARGE }, $c: '$s' });
		await expect(change({ _id: 1, 'a.b': 5 }, { _id: 1, 'a.b': 6 })).rejects.toThrow(/pencere/);
		await change({ _id: 1, 'a.b': { $numberLong: LARGE }, $c: '$s' }, { _id: 1 });
		expect(await whole()).toEqual(now);
		await expect(change({ _id: 1 }, { _id: 1 })).rejects.toThrow(/değişmedi/);
		expect((await data.rows('c', { page: 1, match: '{"s":"y"}' })).total).toBe(1);
		await expect(data.rows('c', { page: 1, match: '{s:1}' })).rejects.toThrow(/JSON/);
		expect((await data.structure('c')).columns.find((c) => c.name === 'l')!.type).toBe('Long');
		expect(await data.query(null, '{"find":"c"}', false)).toMatchObject({
			cut: false,
			changed: null
		});
		await expect(data.query(null, '{"drop":"c"}', false)).rejects.toThrow(/izin ver/);
		await expect(
			data.query(null, '{"aggregate":"c","pipeline":[{"$out":"d"}]}', false)
		).rejects.toThrow(/izin ver/);
		await expect(data.query(null, '{"nope":1}', true)).rejects.toThrow(/nope/);
		const file = await exported(row, data, 'c', 'json');
		expect(file.trim().split('\n')).toHaveLength(2);
		await data.remove('c', key);
		expect((await data.rows('c', first)).total).toBe(1);
		drop(row);
	}, 180_000);

	it.each([
		['redis', '8'],
		['valkey', '9']
	])(
		'%s %s: keys and values of any bytes',
		async (engine, version) => {
			const [row, data] = await make(engine, version);
			await data.insert('0', { key: ODD, value: ODD, ttl: '500' });
			await expect(data.insert('0', { key: ODD, value: 'x' })).rejects.toThrow(/zaten var/);
			await data.query('0', 'SET "bin\\xff" "\\x00\\xff"', true);
			await data.query('0', 'HSET h f 1 g "ç"', true);
			await data.query('0', 'ZADD z 1.5 m', true);
			await data.query('3', 'RPUSH l a b', true);
			expect((await data.objects()).map((o) => [o.id, o.rows])).toEqual([
				['0', 4],
				['3', 1]
			]);
			const page = await data.rows('0', first);
			expect(page.next).toBeNull();
			const odd = page.rows.find((r) => r.cells[0] === ODD)!;
			expect(Number(odd.cells[2])).toBeGreaterThan(400);
			expect((await data.row('0', odd.key))[0]).toMatchObject({ value: ODD, editable: true });
			const update = (values: Values, was: Values) => data.update('0', odd.key!, values, was);
			await update({ value: 'new' }, { value: ODD });
			await expect(update({ value: 'b', ttl: '9' }, { value: ODD })).rejects.toThrow(/pencere/);
			const [value, ttl] = await data.row('0', odd.key);
			expect([value.value, Number(ttl.value) > 400]).toEqual(['new', true]);
			await update({ ttl: null }, {});
			expect((await data.row('0', odd.key))[1].value).toBeNull();
			// regression: a key without a lifetime was called gone when it was told to have none
			await update({ value: ODD, ttl: null }, { value: 'new' });
			await update({ ttl: null }, {});
			await update({ value: 'c', ttl: '300' }, { value: ODD });
			const both = await data.row('0', odd.key);
			expect([both[0].value, Number(both[1].value) > 200]).toEqual(['c', true]);
			// regression: a key that became a list in the meantime was written over by a text
			const hashKey = (await data.rows('0', { page: 1, match: 'h' })).rows[0].key!;
			await expect(data.update('0', hashKey, { value: 'x' }, { value: 'c' })).rejects.toThrow(
				/pencere/
			);
			await expect(data.update('0', 'none', { ttl: '5' }, {})).rejects.toThrow(/artık yok/);
			const bin = page.rows.find((r) => r.cells[0]!.startsWith('bin'))!;
			expect((await data.row('0', bin.key))[0].editable).toBe(false);
			await data.remove('0', bin.key!);
			const hash = (await data.rows('0', { page: 1, match: 'h' })).rows[0];
			expect(JSON.parse((await data.row('0', hash.key))[0].value!)).toEqual({ f: '1', g: 'ç' });
			expect(await data.query('0', 'HGETALL h', false)).toMatchObject({
				columns: ['key', 'value'],
				rows: [
					['f', '1'],
					['g', 'ç']
				]
			});
			await expect(data.query('0', 'DEL h', false)).rejects.toThrow(/izin ver/);
			await expect(data.query('0', 'MONITOR', true)).rejects.toThrow(/istemci/);
			await expect(data.query('0', 'GET h', false)).rejects.toThrow(/WRONGTYPE/);
			drop(row);
		},
		120_000
	);
});
