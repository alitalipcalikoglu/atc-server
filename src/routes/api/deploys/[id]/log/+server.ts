// The log of one deploy (app or site), read when its dialog opens; the release lists ship no logs.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { deployLog } from '#lib/server/apps/deploy-records.js';

/** The dialog shows the end of a long log; the full text stays in the database. */
const LOG_TAIL = 32 * 1024;

export const GET: RequestHandler = ({ params }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(400, { message: 'invalid deploy id' });
	const row = deployLog(id);
	if (!row) error(404, { message: 'deploy not found' });
	return json({
		log: row.log.length > LOG_TAIL ? row.log.slice(-LOG_TAIL) : row.log
	} satisfies Replies['log']);
};
