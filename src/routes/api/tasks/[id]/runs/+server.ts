import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getTask } from '#lib/server/host/tasks.js';
import { taskRuns } from '#lib/server/host/task-runs.js';
import type { TaskRunView } from '#lib/tasks.js';
import type { RequestHandler } from './$types';

/** The last runs of a scheduled task with what each printed, for its history window. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const row = getTask(event.params.id);
	if (!row) error(404, 'unknown task');
	const runs: TaskRunView[] = taskRuns(row.id).map((r) => ({
		id: r.id,
		startedAt: r.startedAt,
		finishedAt: r.finishedAt,
		ok: r.ok,
		result: r.result,
		code: r.code,
		output: r.output
	}));
	return json({ runs } satisfies Replies['tasks/runs']);
};
