import { json } from '@sveltejs/kit';
import pkg from '../../../../package.json' with { type: 'json' };
import { isSetupDone } from '#lib/server/auth/users.js';
import { dbHealthy } from '#lib/server/db/index.js';
import { deepHealth, isLoopback } from '#lib/server/deep-health.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, getClientAddress }) => {
	const db = dbHealthy() ? 'ok' : 'error';
	const setup = db === 'ok' && isSetupDone() ? 'done' : 'pending';
	// `?deep=1` from the server itself (the installer, the self-update): the agent and Caddy too
	const deep =
		url.searchParams.get('deep') === '1' && isLoopback(getClientAddress())
			? await deepHealth(pkg.version)
			: null;
	const ok = db === 'ok' && (deep?.ok ?? true);
	return json(
		{
			ok,
			version: pkg.version,
			db,
			setup,
			uptime: Math.round(process.uptime()),
			...(deep ? { failed: deep.failed } : {})
		},
		{ status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
	);
};
