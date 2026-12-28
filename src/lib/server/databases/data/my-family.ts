// The data view of MySQL and MariaDB, through their own clients.
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentLike } from '#lib/server/agent/client.js';
import { dbOf, userOf } from '#lib/server/databases/engines/my-family.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import * as m from '#lib/paraglide/messages.js';
import { readXml } from './answers.js';
import { EXPORT_MS, READ_MS, runClient, WRITE_MS } from './run.js';
import { type Dialect, sqlSource } from './sql-source.js';
import { readSql } from './sql-text.js';
import { DataError, type DataSource, type Job } from './types.js';

const quoted = (name: string): string => `\`${name.replaceAll('`', '``')}\``;
/**
 * As bytes: whether a backslash counts in a quoted value depends on a setting of the server. As a
 * literal and not through `convert`: a literal takes the collation of the column it is compared
 * with, the result of a function has one of its own (ERROR 1267, tables of `utf8mb4_unicode_ci`).
 */
const text = (value: string): string =>
	value ? `_utf8mb4 x'${Buffer.from(value, 'utf8').toString('hex')}'` : `''`;

/** MariaDB puts a JSON value there as it was written, with its line ends: one record is one line. */
const oneLine = (e: string): string =>
	`replace(replace(${e}, ${text('\n')}, ' '), ${text('\r')}, ' ')`;

const NUMBER = /^(?:tinyint|smallint|mediumint|int|bigint|decimal|float|double|year)\b/;
const BYTES =
	/^(?:binary|varbinary|(?:tiny|medium|long)?blob|geometry|point|linestring|polygon|multi\w+|geom\w+|vector)\b/;
/** Read and written as the number the bits make. */
const BITS = /^bit\b/;
const number = (c: { name: string }): string => `cast(${quoted(c.name)} as unsigned)`;
const yes = (cell: string | null | undefined): boolean => cell === '1';

const OBJECTS = `select table_name as c0, table_type like '%VIEW' as c1, table_rows as c2, data_length + index_length as c3
from information_schema.tables where table_schema = database() order by table_name limit 5000`;
const columns = (
	object: string
): string => `select column_name as c0, column_type as c1, is_nullable = 'YES' as c2,
 column_default as c3, column_key = 'PRI' as c4, extra like '%GENERATED' and extra not like '%DEFAULT_GENERATED%' as c5
from information_schema.columns where table_schema = database() and table_name = ${text(object)} order by ordinal_position`;
const indexes = (
	object: string
): string => `select index_name as c0, group_concat(coalesce(column_name, '…') order by seq_in_index separator ', ') as c1,
 max(non_unique) = 0 as c2, max(index_type) as c3
from information_schema.statistics where table_schema = database() and table_name = ${text(object)}
group by index_name order by index_name <> 'PRIMARY', index_name`;

/** Statements that say how many rows they changed. */
const CHANGES = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH', 'LOAD']);

/** Between two looks at a session that was told to end. */
export const endPause = { ms: 1000 };

export function myData(row: DatabaseRow, a?: AgentLike): DataSource {
	const client = row.engine === 'mariadb' ? 'mariadb' : 'mysql';
	const limits = (write: boolean, ms = write ? WRITE_MS : READ_MS): string => {
		const parts =
			client === 'mariadb'
				? [`max_statement_time = ${ms / 1000}`, ...(write ? [] : ['tx_read_only = 1'])]
				: [`max_execution_time = ${ms}`, ...(write ? [] : ['transaction_read_only = 1'])];
		return `set session lock_wait_timeout = 10, innodb_lock_wait_timeout = 10, ${parts.join(', ')};\n`;
	};
	const job = (format: string[], stdin: string): Job => ({
		cmd: [
			client,
			'-h127.0.0.1',
			`-u${userOf(row)}`,
			'--default-character-set=utf8mb4',
			// off: the commands of the client itself, which a line of a value could look like
			'--binary-mode',
			// rows come as they are found: the client would hold the whole answer in the container
			'--quick',
			...format,
			dbOf(row)
		],
		env: [`MYSQL_PWD=${secretsOf(row).password}`],
		stdin
	});
	/**
	 * Ends the session that holds the lock `mark`. MySQL's own time limit counts for `select` alone:
	 * a change went on after its client was gone, while the panel said it was stopped.
	 */
	const end = async (mark: string): Promise<boolean> => {
		const holder = `is_used_lock('${mark}')`;
		const ask = async (sql: string) =>
			(await runClient(row.containerName, job(['-N', '-B'], `${sql};\n`), { a })).out.trim();
		const id = await ask(`select ${holder}`);
		if (!/^\d+$/.test(id)) return false;
		await ask(`kill ${id}`);
		// what it changed is taken back before the session is gone
		for (let left = 20; left > 0; left--) {
			if ((await ask(`select ${holder}`)) === 'NULL') return true;
			await sleep(endPause.ms);
		}
		return false;
	};
	const whole: Dialect['whole'] = (c) =>
		BYTES.test(c.type)
			? `hex(${quoted(c.name)})`
			: `cast(${BITS.test(c.type) ? number(c) : quoted(c.name)} as char)`;
	const dialect: Dialect = {
		text: 'mysql',
		name: quoted,
		table: quoted,
		value(value, type) {
			if (BYTES.test(type)) {
				if (!/^(?:[0-9a-f]{2})*$/i.test(value)) throw new DataError(m.db_data_hex());
				return `x'${value}'`;
			}
			if (BITS.test(type)) {
				if (!/^\d+$/.test(value)) throw new DataError(m.db_data_bits());
				return value;
			}
			// as a text it would be compared as a floating point number: large keys lose their end
			if (NUMBER.test(type) && /^-?\d+(?:\.\d+)?$/.test(value)) return value;
			return text(value);
		},
		whole,
		same: (e, value) => `cast(${e} as binary) = cast(${text(value)} as binary)`,
		first: (e, chars) => `left(${e}, ${chars})`,
		contains: (e, value) => `locate(lower(${text(value)}), lower(${e})) > 0`,
		insertEmpty: (t) => `insert into ${t} () values ()`,
		oneRow: ' limit 1',
		objects: OBJECTS,
		readObjects: (rows) =>
			rows.map(([name, view, count, size]) => ({
				id: name!,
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
			rows.map(([name, names, unique, kind]) => ({
				name: name!,
				definition: `${(kind ?? '').toLowerCase()} (${names})`,
				unique: yes(unique)
			})),
		header: (cs) => `select ${text(cs.map((c) => `"${c.name.replaceAll('"', '""')}"`).join(','))}`,
		line: (cs, format) =>
			format === 'json'
				? oneLine(
						`json_object(${cs.map((c) => `${text(c.name)}, ${BYTES.test(c.type) ? whole(c) : BITS.test(c.type) ? number(c) : quoted(c.name)}`).join(', ')})`
					)
				: `concat_ws(',', ${cs.map((c) => `ifnull(concat('"', replace(${whole(c)}, '"', '""'), '"'), '')`).join(', ')})`,
		// raw: each row is one text, and its line ends are part of it
		linesJob: (statements) =>
			job(['-N', '-B', '-r'], limits(false, EXPORT_MS) + statements.map((s) => `${s};\n`).join('')),
		async run(statement, write) {
			// a routine has `;` of its own
			// the client takes at most 16 characters
			const mark = randomBytes(6).toString('hex');
			const close = `//${mark}`;
			// kept only once it is over: a session that is ended in the middle leaves nothing behind
			const lock = write ? `do get_lock('atc-${mark}', 0);\nset autocommit = 0;\n` : '';
			const { out, cut } = await runClient(
				row.containerName,
				job(
					['--xml', '--loose-binary-as-hex'],
					`${limits(write)}${lock}delimiter ${close}\n${statement}\n${close}\n${write ? `select row_count() as n\n${close}\ncommit\n${close}\n` : ''}`
				),
				{ write, a, stop: () => end(`atc-${mark}`) }
			);
			const sets = readXml(out);
			const count = write ? Number(sets.pop()?.rows[0]?.[0] ?? -1) : -1;
			const { verb } = readSql(statement, 'mysql');
			return {
				...(sets.at(-1) ?? { columns: [], rows: [] }),
				cut,
				changed: count >= 0 && CHANGES.has(verb) ? count : null
			};
		}
	};
	return sqlSource(dialect);
}
