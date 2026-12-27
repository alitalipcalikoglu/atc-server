// TEST ONLY: psql in the container of a made-up PostgreSQL, for the data tab in the browser tests. It
// knows one table and the statements the panel writes, and answers in psql's own form, so the
// panel's code is the real one. The real clients are tried in e2e-real/database-data.real.spec.ts.
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';

type Row = (string | null)[];
const COLUMNS = ['id', 'name', 'email', 'note', 'created_at'];
const tables = new Map<string, Row[]>();
const FIRST = ['Ayşe Demir', 'Mehmet Kaya', 'Elif Şahin', 'Can Yıldız', 'Zeynep Arslan'];
const rowsOf = (id: string): Row[] => {
	const have =
		tables.get(id) ??
		Array.from({ length: 120 }, (_, i): Row => [
			String(i + 1),
			`${FIRST[i % FIRST.length]} ${i + 1}`,
			i % 7 === 3 ? null : `customer${i + 1}@example.com`,
			i % 5 === 0 ? 'Prefers to be reached by e-mail.' : null,
			'2026-01-02 03:04:05+00'
		]);
	tables.set(id, have);
	return have;
};

const OBJECTS: Row[] = [
	['public.customers', 'customers', 'f', '120', '65536'],
	['public.recent', 'recent', 't', null, null]
];
const STRUCTURE: Row[] = [
	['id', 'bigint', 'f', "nextval('customers_id_seq'::regclass)", 't', 'f'],
	['name', 'text', 'f', null, 'f', 'f'],
	['email', 'text', 't', null, 'f', 'f'],
	['note', 'text', 't', null, 'f', 'f'],
	['created_at', 'timestamp with time zone', 'f', 'now()', 'f', 't']
];
const INDEXES: Row[] = [
	[
		'customers_pkey',
		'CREATE UNIQUE INDEX customers_pkey ON public.customers USING btree (id)',
		't'
	],
	[
		'customers_email_key',
		'CREATE UNIQUE INDEX customers_email_key ON public.customers USING btree (email)',
		't'
	]
];

const plain = (quoted: string): string | null =>
	quoted === 'null' ? null : quoted.slice(1, -1).replaceAll("''", "'");
const VALUE = String.raw`null|'(?:[^']|'')*'`;

/** Whether a row still holds what the statement says it was shown with. */
const unchanged = (row: Row, sql: string): boolean =>
	[
		...sql.matchAll(new RegExp(`"(\\w+)"::text(?: is (null)|\\) collate "C" = (${VALUE}))`, 'g'))
	].every(([, name, none, was]) => row[COLUMNS.indexOf(name)] === (none ? null : plain(was)));

/** The rows a `where` of the panel leaves. */
function filtered(rows: Row[], sql: string): Row[] {
	const at = (name: string) => COLUMNS.indexOf(name);
	const equal = new RegExp(`where "(\\w+)" = (${VALUE})`).exec(sql);
	if (equal) return rows.filter((r) => r[at(equal[1])] === plain(equal[2]));
	const none = /where "(\w+)" is (not )?null/.exec(sql);
	if (none) return rows.filter((r) => (r[at(none[1])] === null) !== !!none[2]);
	const has = new RegExp(`strpos\\(lower\\("(\\w+)"::text\\), lower\\((${VALUE})\\)\\)`).exec(sql);
	if (!has) return rows;
	const part = (plain(has[2]) ?? '').toLowerCase();
	return rows.filter((r) => r[at(has[1])]?.toLowerCase().includes(part));
}

/** What a statement answers: a table, or the tag of a change. */
function answer(rows: Row[], sql: string): { head: string[]; rows: Row[] } | string {
	if (sql.includes('from pg_class c join'))
		return { head: ['a', 'b', 'c', 'd', 'e'], rows: OBJECTS };
	if (sql.includes('from pg_attribute'))
		return { head: ['a', 'b', 'c', 'd', 'e', 'f'], rows: STRUCTURE };
	if (sql.includes('pg_get_indexdef')) return { head: ['a', 'b', 'c'], rows: INDEXES };
	const found = filtered(rows, sql);
	if (sql.startsWith('select count(*)')) return { head: ['n'], rows: [[String(found.length)]] };
	if (sql.startsWith('select case when '))
		return { head: ['same'], rows: found.map((r) => [unchanged(r, sql) ? '1' : '0']) };
	const change = /^(insert|update|delete)\b/.exec(sql)?.[1];
	if (change === 'insert') {
		const [, names, values] = /\(([^)]*)\) values \((.*)\)/s.exec(sql) ?? ['', '', ''];
		const given = [...values.matchAll(new RegExp(VALUE, 'g'))].map((v) => plain(v[0]));
		const id = Math.max(0, ...rows.map((r) => Number(r[0]))) + 1;
		const row: Row = [String(id), '', null, null, '2026-01-02 03:04:05+00'];
		names.split(', ').forEach((n, i) => (row[COLUMNS.indexOf(n.slice(1, -1))] = given[i]));
		rows.push(row);
		return 'INSERT 0 1';
	}
	if (change === 'delete') {
		for (const r of found) rows.splice(rows.indexOf(r), 1);
		return `DELETE ${found.length}`;
	}
	if (change === 'update') {
		const set = sql.slice(0, sql.lastIndexOf(' where '));
		const hit = found.filter((r) => unchanged(r, sql));
		for (const [, name, value] of set.matchAll(new RegExp(`"(\\w+)" = (${VALUE})`, 'g')))
			for (const r of hit) r[COLUMNS.indexOf(name)] = plain(value);
		return `UPDATE ${hit.length}`;
	}
	if (!/^select/i.test(sql)) return 'CREATE TABLE';
	const order = /order by atc_row\."(\w+)"( desc)?/.exec(sql);
	const sorted = order
		? found.toSorted(
				(a, b) =>
					(order[2] ? -1 : 1) *
					(a[COLUMNS.indexOf(order[1])] ?? '').localeCompare(
						b[COLUMNS.indexOf(order[1])] ?? '',
						'en',
						{
							numeric: true
						}
					)
			)
		: found;
	const from = Number(/offset (\d+)/.exec(sql)?.[1] ?? 0);
	const shown = sorted.slice(from, from + Number(/limit (\d+)/.exec(sql)?.[1] ?? 500));
	const keyed = sql.includes(' as "k0"');
	return {
		head: keyed ? [...COLUMNS, 'k0', 'place'] : COLUMNS,
		rows: keyed ? shown.map((r) => [...r, r[0], '16400']) : shown
	};
}

/** `docker.exec` of a statement the panel hands to psql. */
export function fakePsql(
	{ id, cmd, stdin = '' }: OpParams<'docker.exec'>,
	say: (event: string, data: unknown) => void
): OpResult<'docker.exec'> {
	const nothing = cmd.find((c) => c.startsWith('null='))?.slice(5) ?? '';
	const said = answer(rowsOf(id), stdin.replace(/\n;\n$/, ''));
	const cell = (v: string | null) => (v === null ? nothing : `"${v.replaceAll('"', '""')}"`);
	const out =
		typeof said === 'string'
			? `${said}\n`
			: [said.head, ...said.rows].map((r) => `${r.map(cell).join(',')}\n`).join('');
	say('log', { chunk: Buffer.from(out).toString('base64') });
	return { ok: true, exitCode: 0, bytes: Buffer.byteLength(out) };
}
