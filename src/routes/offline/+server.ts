import type { RequestHandler } from './$types';
import { offlinePage } from '#lib/server/panel/pwa.js';

// Fetched by the service worker when it installs; shown in place of a page the server cannot serve.
export const GET: RequestHandler = () =>
	new Response(offlinePage(), {
		headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }
	});
