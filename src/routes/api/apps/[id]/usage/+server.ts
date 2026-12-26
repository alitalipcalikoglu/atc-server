import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudoApi } from '#lib/server/auth/guard.js';
import { getApp } from '#lib/server/apps/apps.js';
import { usageHistory } from '#lib/server/host/usage.js';
import { USAGE_RANGES } from '#lib/app-usage.js';
import type { RequestHandler } from './$types';

/** CPU and memory history of one app for the chart on its overview tab. */
export const GET: RequestHandler = (event) => {
	requireSudoApi(event);
	const app = getApp(event.params.id);
	if (!app) error(404, 'unknown app');
	const range = z
		.enum(USAGE_RANGES)
		.catch('24h')
		.parse(event.url.searchParams.get('range') ?? undefined);
	return json({ points: usageHistory('app', app.id, range) });
};
