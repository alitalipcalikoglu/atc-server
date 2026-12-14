import { json } from '@sveltejs/kit';
import pkg from '../../../../package.json' with { type: 'json' };
import { isSetupDone } from '#lib/server/auth/users.js';
import { dbHealthy } from '#lib/server/db/index.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
	const db = dbHealthy() ? 'ok' : 'error';
	const setup = db === 'ok' && isSetupDone() ? 'done' : 'pending';
	return json(
		{ ok: db === 'ok', version: pkg.version, db, setup, uptime: Math.round(process.uptime()) },
		{ status: db === 'ok' ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
	);
};
