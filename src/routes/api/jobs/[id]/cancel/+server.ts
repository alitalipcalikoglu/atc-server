// Stops a running background job that allows it; the work undoes or leaves what its job describes.
import { auditBy } from '#lib/server/platform/action-kit.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { cancelJob, getJob } from '#lib/server/platform/jobs.js';

export const POST: RequestHandler = (event) => {
	requireSudoApi(event);
	const job = getJob(event.params.id);
	if (!job || !cancelJob(job.id)) error(409, { message: 'not stoppable' });
	auditBy(event, 'jobs.cancel', job.kind, { job: job.id });
	return json({ ok: true });
};
