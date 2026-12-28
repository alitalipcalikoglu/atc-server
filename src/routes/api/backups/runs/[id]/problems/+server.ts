// What went wrong in one backup, for the window that explains it.
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { runProblems } from '#lib/server/backup/run-problems.js';

export const GET: RequestHandler = ({ params }) => {
	const id = Number(params.id);
	if (!Number.isInteger(id) || id <= 0) error(400, { message: 'invalid run id' });
	return json({ problems: runProblems(id) } satisfies Replies['backups/problems']);
};
