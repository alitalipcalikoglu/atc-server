import { describe, expect, it, vi } from 'vitest';
import {
	ADDRESS_HEADER,
	PROXY_HEADER,
	proxyToken,
	withClientAddress
} from '../../../../server/client-address.mjs';

vi.mock('#lib/server/db/index.js', () => ({ dbHealthy: () => true }));
vi.mock('#lib/server/auth/users.js', () => ({ isSetupDone: () => true }));
vi.mock('#lib/server/apps/deep-health.js', async (original) => ({
	...(await original<typeof import('#lib/server/apps/deep-health.js')>()),
	deepHealth: () => Promise.resolve({ ok: false, failed: ['agent'] })
}));

const { GET } = await import('./+server.js');
const token = proxyToken(Buffer.alloc(32, 9).toString('base64'))!;

/** The answer to a request as the panel's own server hands it on. */
async function ask(sent: Record<string, string>, socket: string, query = '?deep=1&usage=1') {
	const headers = withClientAddress({ ...sent }, socket, token) as Record<string, string>;
	const res = await GET({
		url: new URL(`http://panel.test/api/health${query}`),
		request: new Request('http://panel.test/api/health', { headers }),
		getClientAddress: () => headers[ADDRESS_HEADER]
	} as unknown as Parameters<typeof GET>[0]);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('GET /api/health', () => {
	it('checks the agent and Caddy and tells its own use when asked on this machine', async () => {
		const r = await ask({}, '127.0.0.1');
		expect(r.status).toBe(503);
		expect(r.body.failed).toEqual(['agent']);
		expect(r.body.usage).toBeTruthy();
		expect((await ask({}, '::ffff:127.0.0.1')).body.failed).toEqual(['agent']);
	});

	// regression (audit 2026-12-23): a trusted proxy that named 127.0.0.1 as the visitor was taken
	// for the server itself and got the checks and the process figures
	it('does neither for a request that came through the proxy, whatever address it names', async () => {
		const r = await ask({ [ADDRESS_HEADER]: '127.0.0.1', [PROXY_HEADER]: token }, '127.0.0.1');
		expect(r.status).toBe(200);
		expect(r.body).not.toHaveProperty('failed');
		expect(r.body).not.toHaveProperty('usage');
	});

	it('does neither for a request from another machine', async () => {
		const r = await ask({ [ADDRESS_HEADER]: '127.0.0.1' }, '203.0.113.7');
		expect(r.status).toBe(200);
		expect(r.body).not.toHaveProperty('failed');
		expect(r.body).not.toHaveProperty('usage');
	});

	it('answers with the version and the state alone otherwise', async () => {
		const r = await ask({}, '127.0.0.1', '');
		expect(r.body).toMatchObject({ ok: true, db: 'ok', setup: 'done' });
		expect(r.body).not.toHaveProperty('failed');
	});
});
