import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { usageHistory } from '#lib/server/host/usage.js';
import { USAGE_RANGES } from '#lib/app-usage.js';
import type { RequestHandler } from './$types';

/** Docker's own rule for container names. */
const containerName = z
	.string()
	.max(128)
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);

/** CPU and memory history of one container (by name) for the chart on its overview tab. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const name = containerName.safeParse(event.params.name);
	if (!name.success) error(400, 'invalid container name');
	const range = z
		.enum(USAGE_RANGES)
		.catch('24h')
		.parse(event.url.searchParams.get('range') ?? undefined);
	return json({ points: usageHistory('container', name.data, range) });
};
