import { json } from '@sveltejs/kit';
import pkg from '../../../../package.json' with { type: 'json' };
import { dbHealthy } from '#lib/server/db/index.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
	const db = dbHealthy() ? 'ok' : 'error';
	return json(
		{ ok: db === 'ok', version: pkg.version, db, uptime: Math.round(process.uptime()) },
		{ status: db === 'ok' ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
	);
};
