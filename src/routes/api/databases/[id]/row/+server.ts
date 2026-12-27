// GET ?object=&key= — every value of one row, for its window; without a key the fields of a new one.
import { error, json } from '@sveltejs/kit';
import type { Replies } from '#lib/api-replies.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { objectId, withData } from '#lib/server/databases/data-view.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { errText } from '#lib/server/platform/error-text.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getDatabase(event.params.id);
	const object = objectId.safeParse(event.url.searchParams.get('object'));
	if (!row || !object.success) error(404, { message: 'not found' });
	const key = event.url.searchParams.get('key');
	try {
		return json({
			fields: await withData(row, (d) => d.row(object.data, key))
		} satisfies Replies['databases/row']);
	} catch (e) {
		error(400, { message: errText(e) });
	}
};
