import { describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { getCaddyInfo } from './status.js';

const fakeAgent = (handlers: Record<string, () => unknown>): AgentLike =>
	({
		call: (op: string) => {
			const h = handlers[op];
			if (!h) return Promise.reject(new AgentError('unknown_op', op));
			try {
				return Promise.resolve(h());
			} catch (e) {
				return Promise.reject(e instanceof Error ? e : new Error(String(e)));
			}
		}
	}) as AgentLike;

const kept = {
	id: 'atc-dns/*.b.test',
	domain: '*.b.test',
	sans: ['*.b.test'],
	issuer: 'y',
	notBefore: '2026-01-01T00:00:00Z',
	notAfter: '2026-04-01T00:00:00Z'
};

describe('getCaddyInfo', () => {
	it('combines status and certificates', async () => {
		const info = await getCaddyInfo(
			fakeAgent({
				'caddy.status': () => ({ running: true, version: 'v2.9', configLoaded: true }),
				'caddy.certs': () => ({
					certs: [
						{
							id: 'ca/a.test',
							domain: 'a.test',
							issuer: 'x',
							sans: ['a.test'],
							notBefore: '2026-01-01T00:00:00Z',
							notAfter: '2026-04-01T00:00:00Z',
							path: '/p'
						}
					]
				})
			}),
			// the ones the panel keeps itself are listed too, or a site on one would look unprotected
			() => [kept]
		);
		expect(info).toEqual({
			reachable: true,
			running: true,
			version: 'v2.9',
			configLoaded: true,
			certs: [
				{
					id: 'ca/a.test',
					domain: 'a.test',
					sans: ['a.test'],
					issuer: 'x',
					notBefore: '2026-01-01T00:00:00Z',
					notAfter: '2026-04-01T00:00:00Z'
				},
				kept
			]
		});
	});

	it('keeps the status line when only the certificate listing fails', async () => {
		const info = await getCaddyInfo(
			fakeAgent({ 'caddy.status': () => ({ running: false, version: null, configLoaded: false }) })
		);
		expect(info).toMatchObject({ reachable: true, running: false, certs: null });
	});

	it('reports an unreachable Caddy when the status call fails', async () => {
		const info = await getCaddyInfo(fakeAgent({}));
		expect(info).toEqual({
			reachable: false,
			running: false,
			version: null,
			configLoaded: false,
			certs: null
		});
	});
});
