// Called by server/index.mjs when a shell is opened for an account: the environment that belongs to
// it. An app's account gets the app's own Node and variables, like its package.json scripts.
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { appShell } from '#lib/server/apps/app-scripts.js';
import { listApps } from '#lib/server/apps/apps.js';
import { requireSudoApi } from '#lib/server/auth/guard.js';

export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const user = event.url.searchParams.get('user');
	const row = user ? listApps().find((a) => a.user === user) : undefined;
	return json(row ? appShell(row) : {}, { headers: { 'cache-control': 'no-store' } });
};
