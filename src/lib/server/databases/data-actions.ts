// The form actions of the data tab: a row is written or removed, a query is run.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { QUERY_CHARS } from '#lib/db-data.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { ownDatabase } from '#lib/server/databases/database-actions.js';
import { recordedError } from '#lib/server/databases/data/types.js';
import { objectId, withData } from '#lib/server/databases/data-view.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';

const AREA = 'databases';
const key = z.string().min(1).max(20_000);
/** Values by the names of their columns, as JSON: a column may have any name. */
const values = z
	.string()
	.max(1_000_000)
	.transform((text, ctx) => {
		try {
			return z.record(z.string().max(300), z.string().nullable()).parse(JSON.parse(text));
		} catch {
			ctx.addIssue({ code: 'custom', message: 'values' });
			return z.NEVER;
		}
	});

const saveForm = z
	.object({ object: objectId, key: key.optional(), values, was: values.default({}) })
	.strict();
/** With a key the row changes, without one it is new. The audit log names the columns, no values. */
export async function saveRowAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownDatabase(event.params.id);
	const { data } = await parseForm(event.request, saveForm);
	if (!data) return invalid('dataSave', m.db_error_invalid());
	return guarded(
		event,
		AREA,
		data.key === undefined ? 'dataInsert' : 'dataSave',
		row.id,
		() =>
			withData(row, (d) =>
				data.key === undefined
					? d.insert(data.object, data.values)
					: d.update(data.object, data.key, data.values, data.was)
			),
		{ object: data.object, columns: Object.keys(data.values) },
		undefined,
		recordedError
	);
}

export async function removeRowAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownDatabase(event.params.id);
	const { data } = await parseForm(event.request, z.object({ object: objectId, key }).strict());
	if (!data) return invalid('dataRemove', m.db_error_invalid());
	return guarded(
		event,
		AREA,
		'dataRemove',
		row.id,
		() => withData(row, (d) => d.remove(data.object, data.key)),
		{ object: data.object },
		undefined,
		recordedError
	);
}

const queryForm = z
	.object({
		object: objectId.optional(),
		query: z.string().max(QUERY_CHARS),
		write: z.enum(['true', 'false'])
	})
	.strict();
export async function queryAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const row = ownDatabase(event.params.id);
	const { data } = await parseForm(event.request, queryForm);
	if (!data) return invalid('dataQuery', m.db_error_invalid());
	const write = data.write === 'true';
	return guarded(
		event,
		AREA,
		'dataQuery',
		row.id,
		async () => ({
			result: await withData(row, (d) => d.query(data.object ?? null, data.query, write))
		}),
		// not the query itself: it may hold what people wrote about themselves
		{ write },
		undefined,
		recordedError
	);
}
