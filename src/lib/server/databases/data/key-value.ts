// The data view of Redis and Valkey, through their own clients. A key or a value is any bytes: the
// client writes and reads them escaped (`"a\xff"`), and a key is named by that form.
import type { AgentLike } from '#lib/server/agent/client.js';
import { type Cell, type DataField, QUERY_ROWS, type Values } from '#lib/db-data.js';
import * as m from '#lib/paraglide/messages.js';
import { cliOf, type KeyValueEngine } from '#lib/server/databases/engines/key-value.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { runClient } from './run.js';
import { changedMeanwhile, DataError, type DataSource } from './types.js';

type Reply = string | number | boolean | null | Reply[] | { [key: string]: Reply };

/** Characters of a text value that are read and may be edited. */
const VALUE_CHARS = 100_000;
const ITEMS = 1000;

const NAMED: Record<string, number> = { n: 10, r: 13, t: 9, a: 7, b: 8 };
/** The bytes of a text in the client's escaped form. */
export function bytesOf(escaped: string): Buffer {
	const out: Buffer[] = [];
	for (const [, hex, named, other] of escaped.matchAll(/\\x([0-9a-f]{2})|\\(.)|([^\\]+)/gis)) {
		if (hex !== undefined) out.push(Buffer.from(hex, 'hex'));
		else if (named !== undefined)
			out.push(named in NAMED ? Buffer.from([NAMED[named]]) : Buffer.from(named));
		else out.push(Buffer.from(other));
	}
	return Buffer.concat(out);
}
/** Those bytes as text; null when they are none. */
const textOf = (escaped: string): string | null => {
	try {
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytesOf(escaped));
	} catch {
		return null;
	}
};
const shown = (escaped: string): string => textOf(escaped) ?? escaped;
/** A text as one argument on a line of the client. */
export const argument = (text: string): string => {
	const plain = text
		.replace(/["\\]/g, '\\$&')
		// the control characters of one byte; the others are plain characters to the client
		.replace(/\p{Cc}/gu, (c) =>
			c < '\x80' ? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}` : c
		);
	return `"${plain}"`;
};
/** A key the client named: escaped already, and nothing in it ends the argument. */
const ESCAPED = /^(?:[^"\\\n\r]|\\x[0-9a-f]{2}|\\[^x\n\r])*$/i;
const keyArgument = (key: string): string => {
	if (!ESCAPED.test(key)) throw new DataError(m.db_data_row_gone());
	return `"${key}"`;
};

const LIST = `local c, out, n = ARGV[1], {}, 0
repeat
 local r = redis.call('SCAN', c, 'MATCH', ARGV[2], 'COUNT', 100)
 c = r[1]
 for _, k in ipairs(r[2]) do out[#out + 1] = {k, redis.call('TYPE', k).ok, redis.call('PTTL', k)} end
 n = n + 1
until c == '0' or #out >= 50 or n >= 200
return {c, out}`;
const VALUE = `local k = KEYS[1]
local t = redis.call('TYPE', k).ok
local ttl, n = redis.call('PTTL', k), tonumber(ARGV[1])
if t == 'string' then return {t, ttl, redis.call('STRLEN', k), redis.call('GETRANGE', k, 0, tonumber(ARGV[2]))} end
if t == 'hash' then return {t, ttl, redis.call('HLEN', k), redis.call('HSCAN', k, 0, 'COUNT', n)[2]} end
if t == 'list' then return {t, ttl, redis.call('LLEN', k), redis.call('LRANGE', k, 0, n - 1)} end
if t == 'set' then return {t, ttl, redis.call('SCARD', k), redis.call('SSCAN', k, 0, 'COUNT', n)[2]} end
if t == 'zset' then return {t, ttl, redis.call('ZCARD', k), redis.call('ZRANGE', k, 0, n - 1, 'WITHSCORES')} end
if t == 'stream' then return {t, ttl, redis.call('XLEN', k), redis.call('XRANGE', k, '-', '+', 'COUNT', 100)} end
return {t, ttl, 0, false}`;
/**
 * Value and lifetime in one step, with a look at what is there first: `text` or `-`, what it was, what
 * it becomes, and the lifetime (`keep`, `none` or seconds). SET ends another kind of value without
 * asking, and two commands could leave one of them done.
 */
const CHANGE = `local k, ttl = KEYS[1], ARGV[4]
local t = redis.call('TYPE', k).ok
if t == 'none' then return 'gone' end
if ARGV[1] == 'text' then
 if t ~= 'string' or redis.call('GET', k) ~= ARGV[2] then return 'changed' end
 if ttl == 'keep' then redis.call('SET', k, ARGV[3], 'KEEPTTL')
 elseif ttl == 'none' then redis.call('SET', k, ARGV[3])
 else redis.call('SET', k, ARGV[3], 'EX', ttl) end
elseif ttl == 'none' then redis.call('PERSIST', k)
else redis.call('EXPIRE', k, ttl) end
return 'ok'`;

/**
 * The client escapes a text and then writes it as JSON, but leaves a quote in it as `\\"`, which
 * ends the JSON text there. Every escape of its own begins with two backslashes, so it can be told.
 */
export const mended = (line: string): string =>
	line.replace(/\\{4}|\\\\"|\\\\|\\./g, (all) => (all === '\\\\"' ? '\\\\\\"' : all));

/** Read, but not marked so by the server. */
const READS = new Set(['INFO', 'PING', 'ECHO', 'TIME', 'COMMAND', 'LASTSAVE']);
/** Never end, or are words of the client itself. */
const NOT_HERE =
	/^(?:monitor|p?s?subscribe|p?sync|help|quit|exit|connect|clear|shutdown|reset|hello|auth|multi|exec|watch)$/i;

/** An answer with its texts unescaped, for people. */
const forPeople = (r: Reply): Reply =>
	typeof r === 'string'
		? shown(r)
		: Array.isArray(r)
			? r.map(forPeople)
			: r && typeof r === 'object'
				? Object.fromEntries(Object.entries(r).map(([k, v]) => [shown(k), forPeople(v)]))
				: r;
const word = (r: Reply): string => (typeof r === 'object' ? JSON.stringify(r) : String(r));
const cellOf = (r: Reply): Cell => (r === null ? null : word(r));

const pairs = (flat: Reply[]): [string, Reply][] =>
	Array.from({ length: flat.length / 2 }, (_, i) => [word(flat[2 * i]), flat[2 * i + 1]!]);
/** The items of a key that is no text, as JSON. */
function itemsText(type: string, items: Reply): string {
	const plain = forPeople(items);
	const value =
		(type === 'hash' || type === 'zset') && Array.isArray(plain)
			? Object.fromEntries(pairs(plain))
			: plain;
	return JSON.stringify(value, null, 2);
}

export function keyValueData(row: DatabaseRow, a?: AgentLike): DataSource {
	const client = cliOf(row.engine as KeyValueEngine);
	const ask = async (db: string, lines: string[], write = false): Promise<Reply[]> => {
		if (!/^\d{1,5}$/.test(db)) throw new DataError(m.db_data_object_gone({ name: db }));
		const { out, cut } = await runClient(
			row.containerName,
			{
				cmd: [client, '--no-auth-warning', '--quoted-json', '-n', db],
				env: [`REDISCLI_AUTH=${secretsOf(row).password}`],
				stdin: `${lines.join('\n')}\n`
			},
			{ write, a }
		);
		if (cut) throw new DataError(m.db_data_too_large());
		const replies: Reply[] = [];
		for (const l of out.split('\n').filter((l) => l)) {
			const failed = /^error:"(.*)"$/.exec(l);
			if (failed) throw new DataError(failed[1]);
			try {
				replies.push(JSON.parse(mended(l)) as Reply);
			} catch {
				// some answers are a text of many lines (INFO), which the client writes as it is
				return [argument(out.trimEnd()).slice(1, -1)];
			}
		}
		return replies;
	};
	const ttlField = (seconds: Cell): DataField => ({
		name: 'ttl',
		type: 'seconds',
		value: seconds,
		nullable: true,
		editable: true
	});
	const seconds = (ttl: Cell | undefined): number | null => {
		if (ttl === null || ttl === undefined || ttl === '') return null;
		if (!/^[1-9]\d{0,9}$/.test(ttl)) throw new DataError(m.db_data_ttl());
		return Number(ttl);
	};

	return {
		async objects() {
			const [info] = await ask('0', ['INFO keyspace']);
			const counts = new Map([['0', 0]]);
			for (const [, db, keys] of shown(word(info)).matchAll(/db(\d+):keys=(\d+)/g))
				counts.set(db, Number(keys));
			return [...counts].map(([id, rows]) => ({
				id,
				name: `db${id}`,
				kind: 'keyspace' as const,
				rows,
				size: null
			}));
		},
		structure: () => Promise.resolve({ columns: [], indexes: [] }),
		async rows(object, q) {
			const cursor = q.cursor ?? '0';
			if (!/^\d{1,20}$/.test(cursor)) throw new DataError(m.db_data_failed());
			const [reply] = await ask(object, [
				`EVAL ${argument(LIST)} 0 ${cursor} ${argument(q.match || '*')}`
			]);
			const [next, keys] = reply as [string, [string, string, number][]];
			return {
				columns: ['key', 'type', 'ttl'],
				rows: keys.map(([key, type, ttl]) => ({
					cells: [shown(key), type, ttl < 0 ? null : String(Math.ceil(ttl / 1000))],
					key
				})),
				total: null,
				next: next === '0' ? null : next
			};
		},
		async row(object, key) {
			if (key === null)
				return [
					{ name: 'key', type: 'text', value: '', nullable: false, editable: true },
					{ name: 'value', type: 'string', value: '', nullable: false, editable: true },
					ttlField(null)
				];
			const [reply] = await ask(object, [
				`EVAL ${argument(VALUE)} 1 ${keyArgument(key)} ${ITEMS} ${VALUE_CHARS}`
			]);
			const [type, ttl, size, items] = reply as [string, number, number, Reply];
			if (type === 'none') throw new DataError(m.db_data_row_gone());
			const text = type === 'string' ? textOf(word(items)) : null;
			const flat = Array.isArray(items) ? items.length : 0;
			const shownItems = type === 'hash' || type === 'zset' ? flat / 2 : flat;
			return [
				{
					name: 'value',
					type,
					value: type === 'string' ? (text ?? word(items)) : itemsText(type, items),
					nullable: false,
					editable: text !== null && size <= VALUE_CHARS,
					...(type !== 'string' && shownItems < size
						? { first: { shown: shownItems, total: size } }
						: {})
				},
				ttlField(ttl < 0 ? null : String(Math.ceil(ttl / 1000)))
			];
		},
		async insert(object, values: Values) {
			if (!values.key) throw new DataError(m.db_data_key_empty());
			const ttl = seconds(values.ttl);
			const [r] = await ask(
				object,
				[
					`SET ${argument(values.key)} ${argument(values.value ?? '')} NX${ttl ? ` EX ${ttl}` : ''}`
				],
				true
			);
			if (r === null) throw new DataError(m.db_data_key_exists());
		},
		async update(object, key, values, was) {
			const name = keyArgument(key);
			const text = typeof values.value === 'string' ? values.value : null;
			const ttl = 'ttl' in values ? String(seconds(values.ttl) ?? 'none') : 'keep';
			if (text === null && ttl === 'keep') throw new DataError(m.db_data_nothing_changed());
			if (text !== null && typeof was.value !== 'string') throw changedMeanwhile();
			const args = [text === null ? '-' : 'text', was.value ?? '', text ?? '', ttl];
			const [said] = await ask(
				object,
				[`EVAL ${argument(CHANGE)} 1 ${name} ${args.map(argument).join(' ')}`],
				true
			);
			if (said === 'gone') throw new DataError(m.db_data_row_gone());
			if (said !== 'ok') throw changedMeanwhile();
		},
		async remove(object, key) {
			const [n] = await ask(object, [`DEL ${keyArgument(key)}`], true);
			if (!n) throw new DataError(m.db_data_row_gone());
		},
		async query(object, text, write) {
			const line = text.trim();
			if (!line) throw new DataError(m.db_data_query_empty());
			if (/[\n\r]/.test(line)) throw new DataError(m.db_data_query_one());
			const verb = /^[a-z][\w.-]*(?=\s|$)/i.exec(line)?.[0];
			if (!verb || NOT_HERE.test(verb)) throw new DataError(m.db_data_query_client());
			const db = object ?? '0';
			if (!write && !READS.has(verb.toUpperCase())) {
				const [info] = await ask(db, [`COMMAND INFO ${verb}`]);
				const flags = ((info as Reply[])[0] as Reply[] | null)?.[2];
				if (!Array.isArray(flags) || !flags.includes('readonly'))
					throw new DataError(m.db_data_query_reads());
			}
			const from = performance.now();
			const [reply = null] = await ask(db, [line], write);
			const ms = Math.round(performance.now() - from);
			const plain = forPeople(reply);
			const map = plain !== null && typeof plain === 'object' && !Array.isArray(plain);
			const rows: Cell[][] = map
				? Object.entries(plain).map(([k, v]) => [k, cellOf(v)])
				: (Array.isArray(plain) ? plain : [plain]).map((r) => [cellOf(r)]);
			return {
				columns: map ? ['key', 'value'] : ['value'],
				rows: rows.slice(0, QUERY_ROWS),
				cut: rows.length > QUERY_ROWS,
				changed: null,
				ms
			};
		},
		exportJob: () => Promise.resolve(null)
	};
}
