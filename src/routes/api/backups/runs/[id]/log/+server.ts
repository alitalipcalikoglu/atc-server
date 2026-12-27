// The log of one backup run, read when its dialog opens (the run list ships without logs).
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getRun } from '#lib/server/backup/backup-runs.js';

export const GET: RequestHandler = ({ params }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(400, { message: 'invalid run id' });
	const run = getRun(id);
	if (!run) error(404, { message: 'run not found' });
	return json({ log: run.log } satisfies Replies['log']);
};
