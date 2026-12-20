import { json } from '@sveltejs/kit';
import pkg from '../../../../package.json' with { type: 'json' };
import { isSetupDone } from '#lib/server/auth/users.js';
import { dbHealthy } from '#lib/server/db/index.js';
import { deepHealth, isLoopback } from '#lib/server/deep-health.js';
import { selfUsage } from '#lib/shared/node/self-usage.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, getClientAddress }) => {
	const db = dbHealthy() ? 'ok' : 'error';
	const setup = db === 'ok' && isSetupDone() ? 'done' : 'pending';
	const local = isLoopback(getClientAddress());
	// `?deep=1` from the server itself (the installer, the self-update): the agent and Caddy too
	const deep = url.searchParams.get('deep') === '1' && local ? await deepHealth(pkg.version) : null;
	// `?usage=1`, also only from the server itself: what the soak test records of this process
	const usage = url.searchParams.get('usage') === '1' && local ? selfUsage() : null;
	const ok = db === 'ok' && (deep?.ok ?? true);
	return json(
		{
			ok,
			version: pkg.version,
			db,
			setup,
			uptime: Math.round(process.uptime()),
			...(deep ? { failed: deep.failed } : {}),
			...(usage ? { usage } : {})
		},
		{ status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
	);
};
