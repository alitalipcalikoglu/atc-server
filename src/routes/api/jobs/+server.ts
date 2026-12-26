// The background-job tray: every job the registry still holds (running first, newest after),
// without their lines, plus the panel's own update while it runs. Auth comes from the hooks like
// every other /api route.
import type { Replies } from '#lib/api-replies.js';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listJobs } from '#lib/server/platform/jobs.js';
import { panelUpdateJobs } from '#lib/server/panel/panel-update-job.js';

export const GET: RequestHandler = async () =>
	json({ jobs: [...(await panelUpdateJobs()), ...listJobs()] } satisfies Replies['jobs']);
