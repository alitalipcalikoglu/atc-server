// Stops a running background job that allows it; the work undoes or leaves what its job describes.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { cancelJob, getJob } from '#lib/server/platform/jobs.js';

export const POST: RequestHandler = (event) => {
	requireSudoApi(event);
	const job = getJob(event.params.id);
	if (!job || !cancelJob(job.id)) error(409, { message: 'not stoppable' });
	audit(
		signedIn(event).username,
		'jobs.cancel',
		job.kind,
		{ job: job.id },
		event.getClientAddress()
	);
	return json({ ok: true });
};
