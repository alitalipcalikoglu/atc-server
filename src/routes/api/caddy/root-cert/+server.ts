import { error } from '@sveltejs/kit';
import { agent } from '#lib/server/agent/client.js';
import type { RequestHandler } from './$types';

/**
 * The root certificate of Caddy's own authority, which signs the panel's certificate when the
 * panel is opened over HTTPS without a domain: added to a device as trusted, the browser there
 * stops warning. It is public by nature (every visitor is shown the chain it ends).
 */
export const GET: RequestHandler = async () => {
	const { pem } = await agent.call('caddy.authority', {}, { timeoutMs: 10_000 }).catch(() => ({
		pem: null
	}));
	if (!pem) error(404, 'no certificate authority yet');
	return new Response(pem, {
		headers: {
			'content-type': 'application/x-x509-ca-cert',
			'content-disposition': 'attachment; filename="atc-server-root.crt"',
			'cache-control': 'no-store'
		}
	});
};
