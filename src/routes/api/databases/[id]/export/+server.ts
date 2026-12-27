// GET ?object=&format=csv|json and the filter of the page — the rows of a table as a file.
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { EXPORT_FORMATS } from '#lib/db-data.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { exportRows, objectId, rowsQuery } from '#lib/server/databases/data-view.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { contentDisposition } from '#lib/server/host/files.js';
import { auditRead } from '#lib/server/platform/action-kit.js';
import { isBusy } from '#lib/server/platform/busy.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getDatabase(event.params.id);
	const params = event.url.searchParams;
	const object = objectId.safeParse(params.get('object'));
	const format = z.enum(EXPORT_FORMATS).safeParse(params.get('format'));
	if (!row || !object.success || !format.success) error(404, { message: 'not found' });
	auditRead(event, 'databases.dataExport', `${row.id}: ${object.data}`);
	const { body, size } = await exportRows(row, object.data, rowsQuery(params), format.data).catch(
		(e: unknown) => {
			if (isBusy(e)) throw e;
			error(400, { message: errText(e) });
		}
	);
	const name = `${object.data.replace(/["/\\]/g, '')}.${format.data === 'csv' ? 'csv' : 'jsonl'}`;
	return new Response(body, {
		headers: {
			'content-type': format.data === 'csv' ? 'text/csv; charset=utf-8' : 'application/jsonl',
			'content-disposition': contentDisposition(name, false),
			'content-length': String(size),
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};
