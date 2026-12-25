// audit 2026-12-23: stand-ins for the agent took parameters and gave answers the agent would not
import { describe, expect, it } from 'vitest';
import type { AgentLike } from './client.js';
import { checked } from './checked.js';

const loose = (answer: unknown): AgentLike =>
	({ call: () => Promise.resolve(answer) }) as unknown as AgentLike;

describe('a stand-in held to the table of operations', () => {
	it('refuses parameters the agent refuses', async () => {
		const agent = checked(loose({ ok: true }));
		await expect(
			agent.call('remotedisk.remove', { name: 'x', extra: 1 } as never)
		).rejects.toMatchObject({ code: 'bad_request' });
	});

	it('refuses an answer of another shape and passes the agent’s own', async () => {
		await expect(
			checked(loose({ done: 'yes' })).call('remotedisk.remove', { name: 'backup' })
		).rejects.toMatchObject({ code: 'internal' });
		await expect(
			checked(loose({ ok: true })).call('remotedisk.remove', { name: 'backup' })
		).resolves.toEqual({ ok: true });
	});
});
