// The data view of a server that speaks SQL. What differs between them is a `Dialect`: how names and
// values are written, where the server lists its tables, and how its client is run and read.
import {
	CELL_CHARS,
	COUNT_MAX,
	type Cell,
	type DataColumn,
	type DataField,
	type DataIndex,
	type DataObject,
	type ExportFormat,
	QUERY_ROWS,
	ROWS_PAGE,
	type RowsQuery,
	type Values
} from '#lib/db-data.js';
import * as m from '#lib/paraglide/messages.js';
import type { Table } from './answers.js';
import { isRoutine, onlyReads, readSql, type SqlDialect } from './sql-text.js';
import { changedMeanwhile, DataError, type DataSource, type Job } from './types.js';

export type SqlAnswer = Table & { cut: boolean; changed: number | null };
export type Dialect = {
	text: SqlDialect;
	/** A name in the quotes of the server. */
	name(name: string): string;
	/** The table of an object id. */
	table(object: string): string;
	/** A value of a column; its type decides how a number or bytes are written. */
	value(value: string, type: string): string;
	/** The column as text, whole. */
	whole(column: DataColumn): string;
	/** Whether an expression is exactly this text, byte for byte, whatever the column's collation. */
	same(expression: string, value: string): string;
	/** The first characters of an expression. */
	first(expression: string, chars: number): string;
	/** Whether the text of an expression has `value` in it, whatever the case. */
	contains(expression: string, value: string): string;
	/** A new row with nothing given. */
	insertEmpty(table: string): string;
	/** Ends a change so that it can never touch a second row. */
	oneRow: string;
	/** Tells rows of one key apart that lie in different tables; left out where a key is enough. */
	place?: string;
	objects: string;
	readObjects(rows: Cell[][]): DataObject[];
	columns(object: string): string;
	readColumns(rows: Cell[][]): DataColumn[];
	indexes(object: string): string;
	readIndexes(rows: Cell[][]): DataIndex[];
	/** The names of the columns as the first line of a CSV file, and a row (`ROW`) as one of its lines. */
	header(columns: readonly DataColumn[]): string;
	line(columns: readonly DataColumn[], format: ExportFormat): string;
	/** Writes the lines of the statements as they are, one after the other. */
	linesJob(statements: string[]): Job;
	run(statement: string, write: boolean): Promise<SqlAnswer>;
};

/** What a row is called while it is written to a file. */
export const ROW = 'atc_row';

const list = (parts: readonly string[]): string => parts.join(', ');

export function sqlSource(d: Dialect): DataSource {
	const read = async (statement: string): Promise<Cell[][]> => {
		const answer = await d.run(statement, false);
		if (answer.cut) throw new DataError(m.db_data_too_large());
		return answer.rows;
	};
	const columnsOf = async (object: string): Promise<DataColumn[]> => {
		const columns = d.readColumns(await read(d.columns(object)));
		if (!columns.length) throw new DataError(m.db_data_object_gone({ name: object }));
		return columns;
	};
	const find = (columns: readonly DataColumn[], name: string): DataColumn => {
		const column = columns.find((c) => c.name === name);
		if (!column) throw new DataError(m.db_data_column_gone({ name }));
		return column;
	};
	const keyOf = (columns: readonly DataColumn[]) => columns.filter((c) => c.key);

	/** `where` of a filter; empty without one. */
	const where = (columns: readonly DataColumn[], q: RowsQuery): string => {
		if (!q.filter) return '';
		const column = find(columns, q.filter.column);
		const name = d.name(column.name);
		const { op, value } = q.filter;
		if (op === 'null') return ` where ${name} is null`;
		if (op === 'notnull') return ` where ${name} is not null`;
		if (op === 'eq') return ` where ${name} = ${d.value(value, column.type)}`;
		return ` where ${d.contains(d.whole(column), value)}`;
	};
	/** The column itself: a bare name could be one the answer gives its own columns (`c0`). */
	const ofRow = (name: string): string => `${ROW}.${d.name(name)}`;
	/** The key at the end: rows with the same value would change their places between two pages. */
	const order = (columns: readonly DataColumn[], q: RowsQuery): string => {
		const parts = q.sort
			? [`${ofRow(find(columns, q.sort.column).name)} ${q.sort.order === 'desc' ? 'desc' : 'asc'}`]
			: [];
		for (const c of keyOf(columns)) if (c.name !== q.sort?.column) parts.push(ofRow(c.name));
		return parts.length ? ` order by ${list(parts)}` : '';
	};
	const whereKey = (columns: readonly DataColumn[], key: string): string => {
		const keys = keyOf(columns);
		let values: unknown;
		try {
			values = JSON.parse(key);
		} catch {
			values = null;
		}
		const size = keys.length + (d.place ? 1 : 0);
		if (!Array.isArray(values) || !keys.length || values.length !== size)
			throw new DataError(m.db_data_row_gone());
		return ` where ${keys
			.map((c, i) => `${d.name(c.name)} = ${d.value(String(values[i]), c.type)}`)
			.join(
				' and '
			)}${d.place ? ` and ${d.place} = ${d.value(String(values[keys.length]), 'oid')}` : ''}`;
	};
	const written = (columns: readonly DataColumn[], values: Values): [string, string][] =>
		Object.entries(values).map(([name, value]) => {
			const column = find(columns, name);
			if (column.generated) throw new DataError(m.db_data_column_generated({ name }));
			return [d.name(name), value === null ? 'null' : d.value(value, column.type)];
		});
	/** Whether the changed columns still hold what the person was shown. */
	const stillAs = (columns: readonly DataColumn[], names: string[], was: Values): string =>
		names
			.map((name) => {
				const before = was[name];
				if (before === undefined) throw changedMeanwhile();
				const now = d.whole(find(columns, name));
				return before === null ? `${now} is null` : d.same(now, before);
			})
			.join(' and ');

	return {
		objects: async () => d.readObjects(await read(d.objects)),
		async structure(object) {
			const columns = await columnsOf(object);
			return { columns, indexes: d.readIndexes(await read(d.indexes(object))) };
		},
		async rows(object, q) {
			const columns = await columnsOf(object);
			const keys = keyOf(columns);
			const table = d.table(object);
			const shown = columns.map(
				(c, i) => `${d.first(d.whole(c), CELL_CHARS + 1)} as ${d.name(`c${i}`)}`
			);
			// the key once more and whole: what is shown of it may be cut
			const named = keys.map((c, i) => `${d.whole(c)} as ${d.name(`k${i}`)}`);
			if (named.length && d.place) named.push(`${d.place}::text as ${d.name('place')}`);
			const filter = where(columns, q);
			const [rows, count] = await Promise.all([
				read(
					`select ${list([...shown, ...named])} from ${table} as ${ROW}${filter}${order(columns, q)} limit ${ROWS_PAGE} offset ${(q.page - 1) * ROWS_PAGE}`
				),
				read(
					`select count(*) as n from (select 1 as x from ${table}${filter} limit ${COUNT_MAX + 1}) as counted`
				)
			]);
			return {
				columns: columns.map((c) => c.name),
				rows: rows.map((r) => ({
					cells: r.slice(0, columns.length),
					key: keys.length ? JSON.stringify(r.slice(columns.length)) : null
				})),
				total: Number(count[0]?.[0] ?? 0),
				next: null
			};
		},
		async row(object, key): Promise<DataField[]> {
			const columns = await columnsOf(object);
			const values =
				key === null
					? columns.map(() => null)
					: (
							await read(
								`select ${list(columns.map((c, i) => `${d.whole(c)} as ${d.name(`c${i}`)}`))} from ${d.table(object)}${whereKey(columns, key)}`
							)
						)[0];
			if (!values) throw new DataError(m.db_data_row_gone());
			return columns.map((c, i) => ({
				name: c.name,
				type: c.type,
				value: values[i] ?? null,
				nullable: c.nullable,
				editable: !c.generated
			}));
		},
		async insert(object, values) {
			const parts = written(await columnsOf(object), values);
			await d.run(
				parts.length
					? `insert into ${d.table(object)} (${list(parts.map((p) => p[0]))}) values (${list(parts.map((p) => p[1]))})`
					: d.insertEmpty(d.table(object)),
				true
			);
		},
		async update(object, key, values, was) {
			const columns = await columnsOf(object);
			const parts = written(columns, values);
			if (!parts.length) throw new DataError(m.db_data_nothing_changed());
			const table = d.table(object);
			const row = whereKey(columns, key);
			const same = stillAs(columns, Object.keys(values), was);
			const { changed } = await d.run(
				`update ${table} set ${list(parts.map(([n, v]) => `${n} = ${v}`))}${row} and ${same}${d.oneRow}`,
				true
			);
			if (changed !== 0) return;
			// none: gone, another by now, or (MySQL counts no such row) the same value written otherwise
			const [found] = await read(
				`select case when ${same} then 1 else 0 end as same from ${table}${row}`
			);
			if (!found) throw new DataError(m.db_data_row_gone());
			throw found[0] === '1' ? new DataError(m.db_data_nothing_changed()) : changedMeanwhile();
		},
		async remove(object, key) {
			const columns = await columnsOf(object);
			const { changed } = await d.run(
				`delete from ${d.table(object)}${whereKey(columns, key)}${d.oneRow}`,
				true
			);
			if (changed === 0) throw new DataError(m.db_data_row_gone());
		},
		async query(_object, text, write) {
			const sql = readSql(text, d.text);
			if (!sql.statements.length) throw new DataError(m.db_data_query_empty());
			if (sql.open) throw new DataError(m.db_data_query_open());
			if (sql.clientCommand && d.text === 'postgres') throw new DataError(m.db_data_query_client());
			const routine = write && d.text === 'mysql' && isRoutine(text);
			if (sql.statements.length > 1 && !routine) throw new DataError(m.db_data_query_one());
			if (!write && !onlyReads(sql)) throw new DataError(m.db_data_query_reads());
			const from = performance.now();
			const answer = await d.run(routine ? text : sql.statements[0], write);
			return {
				columns: answer.columns,
				rows: answer.rows.slice(0, QUERY_ROWS),
				cut: answer.cut || answer.rows.length > QUERY_ROWS,
				changed: answer.changed,
				ms: Math.round(performance.now() - from)
			};
		},
		async exportJob(object, q, format) {
			const columns = await columnsOf(object);
			const rows = `select ${d.line(columns, format)} from ${d.table(object)} as ${ROW}${where(columns, q)}${order(columns, q)}`;
			return d.linesJob(format === 'csv' ? [d.header(columns), rows] : [rows]);
		}
	};
}
