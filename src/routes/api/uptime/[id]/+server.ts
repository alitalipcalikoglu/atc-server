import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getCheck, uptimeHistory } from '#lib/server/uptime.js';
import { UPTIME_RANGES } from '#lib/uptime.js';
import type { RequestHandler } from './$types';

/** Response time and success share of one check, bucketed for the chart. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const range = z
		.enum(UPTIME_RANGES)
		.catch('24h')
		.parse(event.url.searchParams.get('range') ?? undefined);
	const id = decodeURIComponent(event.params.id);
	if (!getCheck(id)) error(404, 'unknown check');
	return json({ points: uptimeHistory(id, range) });
};
