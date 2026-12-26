import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getCheck, uptimeRange } from '#lib/server/uptime/uptime.js';
import { UPTIME_HISTORY_RANGES } from '#lib/uptime.js';
import type { RequestHandler } from './$types';

/** Response time and success share of one check, bucketed for the chart. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const range = z
		.enum(UPTIME_HISTORY_RANGES)
		.catch('24h')
		.parse(event.url.searchParams.get('range') ?? undefined);
	// decoded by SvelteKit already: a second time made an error of `%25`
	const { id } = event.params;
	if (!getCheck(id)) error(404, 'unknown check');
	return json(uptimeRange(id, range));
};
