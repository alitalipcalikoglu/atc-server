// The data view of PostgreSQL, through psql.
import { randomBytes } from 'node:crypto';
import type { DataSource, Job } from './types.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import * as m from '#lib/paraglide/messages.js';
import { readCsv } from './answers.js';
import { EXPORT_MS, READ_MS, runClient, WRITE_MS } from './run.js';
import { type Dialect, ROW, sqlSource } from './sql-source.js';
import { onlyReads, readSql } from './sql-text.js';
import { DataError } from './types.js';

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
/** A value; the server takes its type from the column it is compared with or written to. */
const text = (value: string): string => {
	if (value.includes('\0')) throw new DataError(m.db_data_zero_byte());
	return `'${value.replaceAll("'", "''")}'`;
};
// The id of a table is its name as `quote_ident` writes it, so it is SQL already; nothing else is
// let through.
const PART = String.raw`(?:"(?:[^"\0]|"")+"|[a-z_][a-z0-9_$]*)`;
const TABLE = new RegExp(`^${PART}\\.${PART}$`);
const table = (object: string): string => {
	if (!TABLE.test(object)) throw new DataError(m.db_data_object_gone({ name: object }));
	return object;
};
const yes = (cell: string | null | undefined): boolean => cell === 't';

const OBJECTS = `select quote_ident(n.nspname) || '.' || quote_ident(c.relname),
 case when n.nspname = 'public' then c.relname else n.nspname || '.' || c.relname end,
 c.relkind in ('v', 'm'), case when c.reltuples < 0 or c.relkind = 'v' then null else c.reltuples::bigint end,
 case when c.relkind in ('r', 'm') then pg_total_relation_size(c.oid) end
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
order by n.nspname <> 'public', n.nspname, c.relname limit 5000`;

const columns = (object: string): string => `select a.attname, format_type(a.atttypid, a.atttypmod),
 not a.attnotnull, pg_get_expr(d.adbin, d.adrelid), coalesce(a.attnum = any(i.indkey), false),
 a.attgenerated <> '' or a.attidentity = 'a'
from pg_attribute a
left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
left join pg_index i on i.indrelid = a.attrelid and i.indisprimary
where a.attrelid = to_regclass(${text(table(object))}) and a.attnum > 0 and not a.attisdropped
order by a.attnum`;

const indexes = (
	object: string
): string => `select c.relname, pg_get_indexdef(i.indexrelid), i.indisunique
from pg_index i join pg_class c on c.oid = i.indexrelid
where i.indrelid = to_regclass(${text(table(object))}) order by not i.indisprimary, c.relname`;

/** `UPDATE 3`: what psql says after a statement that is no question. */
const TAG = /(?:^|\n)([A-Z][A-Z ]*?)((?: \d+)*)\n$/;

export function postgresData(row: DatabaseRow, a?: AgentLike): DataSource {
	const { user, dbName } = engineOf(row).names(row);
	/**
	 * `pieces`: rows come as they are found; the client would hold the whole answer in the container.
	 * It then keeps to itself how many rows a change touched.
	 */
	const job = (
		format: string[],
		write: boolean,
		stdin: string,
		{ pieces = true, ms = write ? WRITE_MS : READ_MS } = {}
	): Job => {
		const options = [
			`statement_timeout=${ms}`,
			'lock_timeout=10000',
			'standard_conforming_strings=on',
			'client_min_messages=warning',
			...(write ? [] : ['default_transaction_read_only=on'])
		];
		return {
			cmd: [
				'psql',
				'-X',
				...format,
				'-v',
				'ON_ERROR_STOP=1',
				'-v',
				'VERBOSITY=default',
				...(pieces ? ['-v', 'FETCH_COUNT=500'] : []),
				'-U',
				user!,
				'-d',
				dbName!
			],
			env: [
				`PGPASSWORD=${secretsOf(row).password}`,
				'PGCLIENTENCODING=UTF8',
				`PGOPTIONS=${options.map((o) => `-c ${o}`).join(' ')}`
			],
			stdin
		};
	};
	const dialect: Dialect = {
		text: 'postgres',
		name: quoted,
		table,
		value: text,
		whole: (c) => `${quoted(c.name)}::text`,
		same: (e, value) => `(${e}) collate "C" = ${text(value)}`,
		first: (e, chars) => `left(${e}, ${chars})`,
		contains: (e, value) => `strpos(lower(${e}), lower(${text(value)})) > 0`,
		insertEmpty: (t) => `insert into ${t} default values`,
		oneRow: '',
		// a table others inherit from shows their rows too, and their keys are their own
		place: 'tableoid',
		objects: OBJECTS,
		readObjects: (rows) =>
			rows.map(([id, name, view, count, size]) => ({
				id: id!,
				name: name!,
				kind: yes(view) ? 'view' : 'table',
				rows: count === null ? null : Number(count),
				size: size === null ? null : Number(size)
			})),
		columns,
		readColumns: (rows) =>
			rows.map(([name, type, nullable, preset, key, generated]) => ({
				name: name!,
				type: type!,
				nullable: yes(nullable),
				default: preset ?? null,
				key: yes(key),
				generated: yes(generated)
			})),
		indexes,
		readIndexes: (rows) =>
			rows.map(([name, definition, unique]) => ({
				name: name!,
				definition: definition!.replace(/^CREATE (?:UNIQUE )?INDEX .*? USING /, ''),
				unique: yes(unique)
			})),
		header: (cs) => `select ${text(cs.map((c) => `"${c.name.replaceAll('"', '""')}"`).join(','))}`,
		line: (cs, format) =>
			format === 'json'
				? // a `json` column keeps the line ends it was written with: one record is one line
					`translate(row_to_json(${ROW})::text, chr(10) || chr(13), '  ')`
				: cs
						.map((c) => `coalesce('"' || replace(${quoted(c.name)}::text, '"', '""') || '"', '')`)
						.join(` || ',' || `),
		linesJob: (statements) =>
			job(['-qAt'], false, statements.map((s) => `${s};\n`).join(''), { ms: EXPORT_MS }),
		async run(statement, write) {
			// a word no value has: an empty text and a null look the same otherwise
			const nothing = `null-${randomBytes(8).toString('hex')}`;
			const sql = readSql(statement, 'postgres');
			const asks = onlyReads(sql) && !(write && sql.verb === 'WITH');
			const { out, cut } = await runClient(
				row.containerName,
				job(['--csv', '-P', `null=${nothing}`], write, `${statement}\n;\n`, { pieces: asks }),
				{ write, a }
			);
			// a question has no tag, and the last line of its answer could look like one
			const tag = asks ? null : TAG.exec(out);
			const table = tag ? out.slice(0, tag.index + (tag.index ? 1 : 0)) : out;
			const count = tag?.[2]?.trim().split(' ').at(-1);
			return { ...readCsv(table, nothing, cut), cut, changed: count ? Number(count) : null };
		}
	};
	return sqlSource(dialect);
}
