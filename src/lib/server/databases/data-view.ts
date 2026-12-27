// The data tab of a database: what its address asks for, read and changed through the engine's own
// client (data/), and a table written to a file.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
	type DataObject,
	type ExportFormat,
	FILTER_OPS,
	type RowsPage,
	type RowsQuery,
	type Structure
} from '#lib/db-data.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { config } from '#lib/server/config.js';
import { dataOf } from '#lib/server/databases/data/index.js';
import type { DataSource } from '#lib/server/databases/data/types.js';
import { DataError, recordedError } from '#lib/server/databases/data/types.js';
import { claimDatabase } from '#lib/server/databases/holds.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { downloadStream } from '#lib/server/host/files.js';
import { removeGone } from '#lib/server/host/remove-files.js';
import { log } from '#lib/server/log.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { errText } from '#lib/server/platform/error-text.js';
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';

export const objectId = z.string().min(1).max(600);
const VIEWS = ['records', 'structure', 'query'] as const;
export type DataPage = {
	view: (typeof VIEWS)[number];
	object: string | null;
	query: RowsQuery;
	/** Why there is nothing to show; what the server or its client said. */
	error: string | null;
	objects: DataObject[] | null;
	rows: RowsPage | null;
	structure: Structure | null;
};

/** The rows an address asks for; what it says wrong counts as not said. */
export function rowsQuery(params: URLSearchParams): RowsQuery {
	const text = (name: string, max = 1000): string => (params.get(name) ?? '').slice(0, max);
	const op = z.enum(FILTER_OPS).safeParse(text('op')).data;
	const page = z.coerce.number().int().min(1).max(1_000_000).catch(1).parse(text('page'));
	const needsValue = op === 'eq' || op === 'contains';
	return {
		page,
		...(text('cursor') ? { cursor: text('cursor') } : {}),
		...(text('sort')
			? { sort: { column: text('sort'), order: text('order') === 'desc' ? 'desc' : 'asc' } }
			: {}),
		...(op && text('column') && (!needsValue || text('value'))
			? { filter: { column: text('column'), op, value: text('value') } }
			: {}),
		...(text('match', 10_000) ? { match: text('match', 10_000) } : {})
	};
}

/** Works on the data beside others; not while a restore or an update has the database. */
export async function withData<T>(
	row: DatabaseRow,
	work: (data: DataSource) => Promise<T>
): Promise<T> {
	const release = claimDatabase(row.id, 'shared');
	try {
		return await work(dataOf(row));
	} finally {
		release();
	}
}

export async function dataPage(
	row: DatabaseRow,
	running: boolean,
	params: URLSearchParams
): Promise<DataPage> {
	const page: DataPage = {
		view: z.enum(VIEWS).catch('records').parse(params.get('view')),
		object: objectId.safeParse(params.get('object')).data ?? null,
		query: rowsQuery(params),
		error: null,
		objects: null,
		rows: null,
		structure: null
	};
	if (!running) return { ...page, error: m.db_data_stopped() };
	const { object } = page;
	try {
		await withData(row, async (data) => {
			if (page.view === 'query') return;
			if (object === null) page.objects = await data.objects();
			else if (page.view === 'structure') page.structure = await data.structure(object);
			else page.rows = await data.rows(object, page.query);
		});
	} catch (e) {
		if (!(e instanceof DataError))
			log.warn({ database: row.id, err: recordedError(e) }, 'the data of a database was not read');
		page.error = errText(e);
	}
	return page;
}

/** How long a table may take to be written to a file: the browser waits for the first byte. */
const EXPORT_MS = 4 * 60_000;
const EXPORTS_DIR = () => `${config.DATA_DIR}/exports`;
/**
 * What the files of the exports may take together: this many, each up to this size. How large one
 * gets is not known before, so its room cannot be held; the agent ends one that reaches the limit
 * or the floor of the disk.
 */
export const EXPORTS_AT_ONCE = 2;
export const EXPORT_BYTES = 2 * 1024 ** 3;
let exports = 0;
/**
 * What a panel that was stopped in the middle left behind goes once, before the first file of this
 * one: looked at with each export, two that began together removed each other's.
 */
let swept: Promise<unknown> | null = null;
const sweep = (a: AgentLike): Promise<unknown> =>
	(swept ??= removeGone(a, EXPORTS_DIR(), { recursive: true }).catch((e: unknown) => {
		swept = null;
		throw e;
	}));

/**
 * The rows of a table as a file. It is on the disk only as long as it is being sent. The database is
 * held until the file is whole: a restore or an update in the middle would cut it.
 */
export async function exportRows(
	row: DatabaseRow,
	object: string,
	query: RowsQuery,
	format: ExportFormat,
	a: AgentLike = agent
): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
	const dir = `${EXPORTS_DIR()}/${row.id}`;
	const path = `${dir}/${randomUUID()}`;
	if (exports >= EXPORTS_AT_ONCE) throw new BusyError(m.db_data_exports_busy());
	exports++;
	let over = false;
	const done = (): void => {
		if (over) return;
		over = true;
		// its place is free once its room is
		removeGone(a, path, { recursive: false })
			.catch((e: unknown) =>
				log.warn({ path, err: errMessage(e) }, 'an exported table was not removed')
			)
			.finally(() => exports--);
	};
	try {
		await sweep(a);
		let said = '';
		const r = await withData(row, async (data) => {
			const job = await data.exportJob(object, query, format);
			if (!job) throw new DataError(m.db_data_no_format());
			await a.call('fs.mkdir', { path: dir, mode: 0o700 });
			return a.call(
				'docker.exec',
				{
					id: row.containerName,
					...job,
					stdoutFile: path,
					stdoutMax: EXPORT_BYTES,
					timeoutMs: EXPORT_MS
				},
				{
					timeoutMs: EXPORT_MS + 15_000,
					onEvent: (_event, data) => {
						said = `${said}${(data as { line?: string }).line ?? ''}\n`.slice(-2000);
					}
				}
			);
		});
		if (r.exitCode !== 0) throw new DataError(said.trim() || m.db_data_failed());
		const from = downloadStream(path, { size: r.bytes }).getReader();
		const body = new ReadableStream<Uint8Array>({
			async pull(ctrl) {
				try {
					const { value, done: end } = await from.read();
					if (!end) return ctrl.enqueue(value);
					ctrl.close();
				} catch (e) {
					ctrl.error(e);
				}
				done();
			},
			async cancel(why) {
				await from.cancel(why).catch(() => undefined);
				done();
			}
		});
		return { body, size: r.bytes };
	} catch (e) {
		done();
		if (e instanceof AgentError && (e.detail as { full?: boolean } | null)?.full)
			throw new DataError(m.db_data_export_large({ size: formatBytes(EXPORT_BYTES) }));
		throw e;
	}
}
