import { PROTOCOL_VERSION } from '#lib/shared/agent/protocol.js';
import { describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { isLoopback } from '#lib/shared/node/loopback.js';
import { deepHealth } from './deep-health.js';

const agentWith = (answers: Record<string, unknown>): AgentLike =>
	({
		call: (op: string) =>
			op in answers && answers[op] !== undefined
				? Promise.resolve(answers[op])
				: Promise.reject(new Error(`${op}: no answer`))
	}) as unknown as AgentLike;

// an update counted as healthy while the agent (every management operation) did not answer, or
// still ran the old release
describe('deep health', () => {
	const fine = {
		'agent.ping': { version: '1.2.0', protocol: PROTOCOL_VERSION },
		'system.info': { hostname: 'x' },
		'caddy.status': { running: true }
	};

	// the number was written down and never looked at
	it('fails when the two halves speak different protocols', async () => {
		const old = { ...fine, 'agent.ping': { version: '1.2.0', protocol: PROTOCOL_VERSION + 1 } };
		await expect(deepHealth('1.2.0', agentWith(old))).resolves.toMatchObject({
			failed: ['version']
		});
	});

	it('passes when the agent of this version answers and Caddy runs', async () => {
		await expect(deepHealth('1.2.0', agentWith(fine))).resolves.toEqual({ ok: true, failed: [] });
	});

	it('names every check that fails', async () => {
		await expect(deepHealth('1.2.0', agentWith({}))).resolves.toEqual({
			ok: false,
			failed: ['agent', 'system', 'caddy']
		});
		await expect(
			deepHealth('1.3.0', agentWith({ ...fine, 'caddy.status': { running: false } }))
		).resolves.toEqual({ ok: false, failed: ['version', 'caddy'] });
	});

	it('is asked from the server itself only', () => {
		expect(['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.0.1.1'].every(isLoopback)).toBe(true);
		expect(['10.0.0.1', '::ffff:10.0.0.1', '2001:db8::1', ''].some(isLoopback)).toBe(false);
	});
});
