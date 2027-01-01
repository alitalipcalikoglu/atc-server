import { expect, it, vi } from 'vitest';
const stand = { call: vi.fn() };
vi.mock('#lib/server/agent/client.js', () => ({ agent: stand }));
const { agentOf } = await import('./agent-of.js');

// regression: a test that put its own agent in place still asked the real one of the machine
it('is the agent a test put in the place of the real one, and its own before that', () => {
	expect(agentOf({})).toBe(stand);
	const own = { call: vi.fn() };
	expect(agentOf({ agent: own })).toBe(own);
});
