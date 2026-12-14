import type { RequestHandler } from './$types';
import { manifest } from '#lib/server/pwa.js';

export const GET: RequestHandler = () =>
	new Response(JSON.stringify(manifest()), {
		headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' }
	});
