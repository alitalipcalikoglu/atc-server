// Shared request handler for `PUT /api/{apps,sites}/[id]/archive?name=<file>`: the raw archive body
// streams to the folder archives wait in and an archive deploy job starts; the response carries the job id.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { archiveName, uploadAndDeploy, type DeployTarget } from '#lib/server/apps/deploy-jobs.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

export function archiveUploadHandler(target: DeployTarget) {
	return async (event: RequestEvent<{ id: string }>): Promise<Response> => {
		requireSudoApi(event);
		const name = archiveName.safeParse(event.url.searchParams.get('name'));
		if (!name.success) error(400, { message: 'invalid archive name' });
		const size = Number(event.request.headers.get('content-length'));
		if (!Number.isInteger(size) || size <= 0) error(411, { message: 'content-length required' });
		if (!event.request.body) error(400, { message: 'empty body' });
		const actor = signedIn(event).username;
		try {
			const job = await uploadAndDeploy(target, event.params.id, event.request.body, {
				name: name.data,
				size,
				actor
			});
			audit(
				actor,
				`${target}.deploy.archive`,
				event.params.id,
				{ name: name.data, size, job: job.id },
				event.getClientAddress()
			);
			return json({ ok: true, job: job.id });
		} catch (e) {
			if (e instanceof JobConflictError) error(409, { message: 'deploy already running' });
			if (e instanceof AgentError) error(e.code === 'conflict' ? 409 : 400, { message: e.message });
			if (e instanceof Error && e.message.endsWith('not found')) error(404, { message: e.message });
			throw e;
		}
	};
}
