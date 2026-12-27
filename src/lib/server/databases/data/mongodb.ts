// The data view of MongoDB, through mongosh. One fixed script does the work; what the person typed
// reaches it as data and is read as Extended JSON, never run as code.
import type { AgentLike } from '#lib/server/agent/client.js';
import {
	CELL_CHARS,
	COUNT_MAX,
	type DataIndex,
	type DataObject,
	QUERY_ROWS,
	ROWS_PAGE,
	type Values
} from '#lib/db-data.js';
import * as m from '#lib/paraglide/messages.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { secretsOf } from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { READ_MS, runClient } from './run.js';
import { changedMeanwhile, DataError, type DataSource, type Job } from './types.js';

/** The one field of a document's window. */
const DOCUMENT = 'document';
/** Commands that only read; an aggregation that writes its result is told apart in the script. */
const READS = [
	'find',
	'aggregate',
	'count',
	'distinct',
	'explain',
	'listCollections',
	'listIndexes',
	'collStats',
	'dbStats',
	'ping',
	'buildInfo',
	'serverStatus',
	'hello',
	'connectionStatus',
	'validate'
];

const SCRIPT = String.raw`
const q = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const E = process.env;
const say = (v) => print(JSON.stringify(v));
// a whole number of 64 bits would lose its end as a plain JSON number
const keep = (v) => v === null || typeof v !== 'object' ? v
	: v._bsontype === 'Long' ? { $numberLong: v.toString() }
	: Array.isArray(v) ? v.map(keep)
	: v._bsontype || v instanceof Date || v instanceof RegExp || ArrayBuffer.isView(v) ? v
	: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keep(x)]));
const show = (v, space) => EJSON.stringify(keep(v), null, space);
const full = (v) => EJSON.stringify(v, { relaxed: false });
const read = (t) => EJSON.parse(t, { relaxed: false });
const kind = (v) => v === null ? 'null' : Array.isArray(v) ? 'array' : v._bsontype || (v instanceof Date ? 'Date' : typeof v);
try {
	const db = new Mongo('mongodb://' + encodeURIComponent(E.U) + ':' + encodeURIComponent(E.P) + '@127.0.0.1/?authSource=admin').getDB(E.D);
	const c = q.object ? db.getCollection(q.object) : null;
	if (q.op === 'objects') {
		const all = db.getCollectionInfos().filter((i) => !i.name.startsWith('system.'));
		const out = [];
		for (const i of all) {
			const o = { id: i.name, name: i.name, kind: i.type === 'view' ? 'view' : 'collection', rows: null, size: null };
			if (i.type !== 'view' && out.length < 200) {
				const s = db.getCollection(i.name).aggregate([{ $collStats: { storageStats: {} } }]).toArray()[0];
				o.rows = Number(s.storageStats.count);
				o.size = Number(s.storageStats.storageSize) + Number(s.storageStats.totalIndexSize);
			}
			out.push(o);
		}
		say(out.sort((a, b) => (a.name < b.name ? -1 : 1)));
	} else if (q.op === 'structure') {
		const fields = {};
		const some = c.find({}).limit(200).maxTimeMS(q.ms).toArray();
		for (const d of some) for (const [k, v] of Object.entries(d)) (fields[k] ??= {})[kind(v)] = (fields[k][kind(v)] ?? 0) + 1;
		let indexes = [];
		try { indexes = c.getIndexes(); } catch (e) { indexes = []; }
		say({
			fields: Object.entries(fields).map(([name, kinds]) => ({ name, kinds: Object.keys(kinds), all: Object.values(kinds).reduce((a, b) => a + b, 0) === some.length })),
			indexes: indexes.map((i) => ({ name: i.name, definition: show(i.key), unique: !!i.unique || i.name === '_id_' }))
		});
	} else if (q.op === 'rows') {
		const filter = read(q.match || '{}');
		const found = c.find(filter).sort({ _id: q.desc ? -1 : 1 }).skip(q.skip).limit(q.limit).maxTimeMS(q.ms).toArray();
		const total = c.countDocuments(filter, { limit: q.count, maxTimeMS: q.ms });
		say({ total, rows: found.map((d) => ({ key: full(d._id), id: show(d._id).slice(0, q.chars), text: show(d).slice(0, q.chars) })) });
	} else if (q.op === 'row') {
		const d = c.findOne({ _id: read(q.key) });
		say(d ? { text: show(d, 2) } : null);
	} else if (q.op === 'insert') {
		c.insertOne(read(q.text));
		say({ n: 1 });
	} else if (q.op === 'remove') {
		say({ n: c.deleteOne({ _id: read(q.key) }).deletedCount });
	} else if (q.op === 'update') {
		// only the fields that were changed are written: the others keep their exact types, and what
		// an app wrote to them in the meantime
		const was = read(q.was), now = read(q.text), set = {}, gone = {};
		for (const k of Object.keys(now)) if (!(k in was) || full(was[k]) !== full(now[k])) set[k] = now[k];
		for (const k of Object.keys(was)) if (!(k in now)) gone[k] = '';
		const change = {};
		if (Object.keys(set).length) change.$set = set;
		if (Object.keys(gone).length) change.$unset = gone;
		const names = [...Object.keys(set), ...Object.keys(gone)];
		const _id = read(q.key);
		// every field that changes still holds what the person was shown, looked at in the same step
		const field = (k) => ({ $getField: { field: { $literal: k }, input: '$$ROOT' } });
		const same = names.map((k) => k in was
			? { $eq: [field(k), { $literal: was[k] }] }
			: { $eq: [{ $type: field(k) }, 'missing'] });
		const odd = names.some((k) => k === '' || k.includes('.') || k.startsWith('$'));
		// $set reads a dot as a path: such a name is written by an expression, and the rest of the
		// document stays what it is now
		const written = () => [{ $replaceWith: names.reduce((input, k) => ({
			$setField: { field: { $literal: k }, input, value: k in gone ? '$$REMOVE' : { $literal: set[k] } }
		}), '$$ROOT') }];
		const n = names.length ? c.updateOne({ _id, $expr: { $and: same } }, odd ? written() : change).matchedCount : 0;
		say({ n, there: n > 0 || c.countDocuments({ _id }) > 0, changes: names.length });
	} else if (q.op === 'query') {
		const command = read(q.text);
		const name = Object.keys(command)[0];
		const writes = !q.reads.includes(name) || (name === 'aggregate' && (command.pipeline ?? []).some((s) => '$out' in s || '$merge' in s));
		if (writes && !q.write) say({ refused: true });
		else {
			if (name === 'aggregate') command.cursor ??= {};
			if (name === 'find') command.batchSize ??= q.limit;
			if (name === 'aggregate' && command.cursor) command.cursor.batchSize ??= q.limit;
			if (['find', 'aggregate', 'count', 'distinct'].includes(name)) command.maxTimeMS ??= q.ms;
			const r = db.runCommand(command);
			const batch = r.cursor ? r.cursor.firstBatch : null;
			for (const k of ['$clusterTime', 'operationTime']) delete r[k];
			say({
				rows: (batch ?? [r]).slice(0, q.limit).map((d) => show(d)),
				cut: !!batch && (batch.length > q.limit || String(r.cursor.id) !== '0'),
				changed: writes ? Number(r.nModified ?? r.n ?? 0) : null
			});
		}
	}
} catch (e) {
	say({ error: String(e.message ?? e) });
}
`;

/** Arguments: the user, the database, the collection. The filter comes through standard input. */
const EXPORT = [
	// the tool reads the file of the filter twice, which a pipe does not allow
	'f=$(mktemp) && trap \'rm -f "$f"\' EXIT && cat > "$f" || exit 1',
	'mongoexport --quiet --username="$1" --authenticationDatabase=admin --db="$2" --collection="$3" --queryFile="$f" --config=/dev/fd/3 3<<EOF',
	'password: "$PASSWORD"',
	'EOF'
].join('\n');

/** Extended JSON the person typed; the script would only say that it is wrong somewhere. */
function document(text: string): string {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (e) {
		throw new DataError(m.db_data_json({ reason: (e as Error).message }));
	}
	if (value === null || typeof value !== 'object' || Array.isArray(value))
		throw new DataError(m.db_data_json_object());
	return text;
}

export function mongoData(row: DatabaseRow, a?: AgentLike): DataSource {
	const { user, dbName } = engineOf(row).names(row);
	const { password } = secretsOf(row);
	async function ask<T>(request: Record<string, unknown>, write = false): Promise<T> {
		const { out, cut } = await runClient(
			row.containerName,
			{
				cmd: ['mongosh', '--nodb', '--quiet', '--norc', '--eval', SCRIPT],
				env: [`U=${user}`, `P=${password}`, `D=${dbName}`, 'HOME=/tmp'],
				stdin: JSON.stringify({ ...request, ms: READ_MS })
			},
			{ write, a }
		);
		if (cut) throw new DataError(m.db_data_too_large());
		const said = JSON.parse(out) as T;
		if (said && typeof said === 'object' && 'error' in said)
			throw new DataError(String(said.error));
		return said;
	}
	const one = async (request: Record<string, unknown>): Promise<void> => {
		const { n } = await ask<{ n: number }>(request, true);
		if (!n) throw new DataError(m.db_data_nothing_changed());
	};
	const typed = (values: Values): string => document(values[DOCUMENT] ?? '');

	return {
		objects: () => ask<DataObject[]>({ op: 'objects' }),
		async structure(object) {
			const s = await ask<{
				fields: { name: string; kinds: string[]; all: boolean }[];
				indexes: DataIndex[];
			}>({ op: 'structure', object });
			return {
				columns: s.fields.map((f) => ({
					name: f.name,
					type: f.kinds.join(' | '),
					nullable: !f.all || f.kinds.includes('null'),
					default: null,
					key: f.name === '_id',
					generated: false
				})),
				indexes: s.indexes
			};
		},
		async rows(object, q) {
			const r = await ask<{ total: number; rows: { key: string; id: string; text: string }[] }>({
				op: 'rows',
				object,
				match: q.match ? document(q.match) : '',
				desc: q.sort?.order === 'desc',
				skip: (q.page - 1) * ROWS_PAGE,
				limit: ROWS_PAGE,
				count: COUNT_MAX + 1,
				chars: CELL_CHARS + 1
			});
			return {
				columns: ['_id', DOCUMENT],
				rows: r.rows.map((d) => ({ cells: [d.id, d.text], key: d.key })),
				total: r.total,
				next: null
			};
		},
		async row(object, key) {
			const found =
				key === null
					? { text: '{\n  \n}' }
					: await ask<{ text: string } | null>({ op: 'row', object, key });
			if (!found) throw new DataError(m.db_data_row_gone());
			return [{ name: DOCUMENT, type: 'json', value: found.text, nullable: false, editable: true }];
		},
		insert: (object, values) => one({ op: 'insert', object, text: typed(values) }),
		async update(object, key, values, was) {
			const { n, there, changes } = await ask<{ n: number; there: boolean; changes: number }>(
				{ op: 'update', object, key, text: typed(values), was: typed(was) },
				true
			);
			if (n) return;
			if (!there) throw new DataError(m.db_data_row_gone());
			throw changes ? changedMeanwhile() : new DataError(m.db_data_nothing_changed());
		},
		remove: (object, key) => one({ op: 'remove', object, key }),
		async query(_object, text, write) {
			const from = performance.now();
			const r = await ask<
				{ refused: true } | { rows: string[]; cut: boolean; changed: number | null }
			>({ op: 'query', text: document(text), reads: READS, write, limit: QUERY_ROWS }, write);
			if ('refused' in r) throw new DataError(m.db_data_query_reads());
			return {
				columns: [DOCUMENT],
				rows: r.rows.map((d) => [d]),
				cut: r.cut,
				changed: r.changed,
				ms: Math.round(performance.now() - from)
			};
		},
		exportJob(object, q, format) {
			if (format !== 'json') return Promise.resolve(null);
			const job: Job = {
				cmd: ['sh', '-c', EXPORT, 'export', user!, dbName!, object],
				env: [`PASSWORD=${password}`],
				stdin: q.match ? document(q.match) : '{}'
			};
			return Promise.resolve(job);
		}
	};
}
