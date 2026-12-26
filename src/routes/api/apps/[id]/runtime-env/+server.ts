import type { Replies } from '#lib/api-replies.js';
import { errMessage } from '#lib/shared/error-message.js';
import { agentFailure } from '#lib/server/platform/failure.js';
import { error, json } from '@sveltejs/kit';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getApp } from '#lib/server/apps/apps.js';
import { appRuntimeEnv } from '#lib/server/apps/app-runtime.js';
import { log } from '#lib/server/log.js';
import type { RequestHandler } from './$types';

/** The environment the app's running processes were started with, for the overview's window. */
export const GET: RequestHandler = async (event) => {
	requireSudoApi(event);
	const row = getApp(event.params.id);
	if (!row) error(404, 'unknown app');
	try {
		return json({ processes: await appRuntimeEnv(row) } satisfies Replies['apps/runtime-env']);
	} catch (e) {
		log.warn({ app: row.id, err: errMessage(e) }, 'runtime env');
		agentFailure(e, 'the environment could not be read');
	}
};
