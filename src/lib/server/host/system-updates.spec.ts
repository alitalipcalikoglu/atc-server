import { beforeEach, describe, expect, it, vi } from 'vitest';

const call = vi.fn();
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));
vi.mock('#lib/server/agent/stream.js', () => ({ streamOp: vi.fn() }));
vi.mock('#lib/server/host/monitor.js', () => ({ agentReady: () => true }));
vi.mock('#lib/server/config.js', () => ({
	config: { AGENT_SOCKET: '/nonexistent.sock', LOG_LEVEL: 'silent' }
}));
vi.stubEnv('ATC_E2E_FAKE_STATS', '');

const { listUpdates, updatesNow, updatesSummary } = await import('./system.js');
const { bustScope, resetCaches } = await import('#lib/server/platform/cache.js');

const updates = (n: number) => ({
	packages: Array.from({ length: n }, (_, i) => ({
		name: `p${i}`,
		current: '1',
		candidate: '2',
		security: i === 0
	})),
	checkedAt: '2026-01-01T00:00:00.000Z',
	rebootRequired: false
});

describe('apt updates cache', () => {
	beforeEach(() => {
		call.mockReset();
		resetCaches();
	});

	// regression: the look behind an open alert emptied the home tile until apt had answered
	it('reads anew for a look while the old list stays', async () => {
		call.mockResolvedValueOnce(updates(2));
		await updatesSummary();
		let answer: (u: unknown) => void = () => {};
		call.mockReturnValueOnce(new Promise((done) => (answer = done)));
		const now = updatesNow();
		expect((await updatesSummary())?.count).toBe(2);
		answer(updates(0));
		expect((await now)?.count).toBe(0);
		expect((await updatesSummary())?.count).toBe(0);
	});

	it('serves the services tab and the home tile from one agent call', async () => {
		call.mockResolvedValue(updates(2));
		expect((await listUpdates(false)).packages).toHaveLength(2);
		expect(await updatesSummary()).toEqual({
			count: 2,
			security: 1,
			rebootRequired: expect.any(Boolean) as boolean,
			outside: []
		});
		expect((await listUpdates(false)).packages).toHaveLength(2);
		expect(call).toHaveBeenCalledTimes(1);
		expect(call.mock.calls[0][1]).toEqual({ refresh: false });
	});

	// regression: Caddy and Docker have no security part in their sources: a waiting version of the
	// programs that face the network was told to nobody
	it('names the waiting versions of Caddy and Docker', async () => {
		const of = (name: string) => ({ name, current: '1', candidate: '2.11.9', security: false });
		call.mockResolvedValue({ ...updates(0), packages: ['caddy', 'docker-ce', 'vim'].map(of) });
		expect((await updatesSummary())?.outside).toEqual(['caddy 2.11.9', 'docker-ce 2.11.9']);
	});

	it('a refresh replaces the cache and a scope bust empties it', async () => {
		call.mockResolvedValueOnce(updates(2)).mockResolvedValueOnce(updates(3));
		await listUpdates(false);
		expect((await listUpdates(true)).packages).toHaveLength(3);
		expect(call.mock.calls[1][1]).toEqual({ refresh: true });
		expect(await updatesSummary()).toEqual({
			count: 3,
			security: 1,
			rebootRequired: expect.any(Boolean) as boolean,
			outside: []
		});
		expect(call).toHaveBeenCalledTimes(2);
		expect(bustScope('services')).toContain('packages.updates');
		call.mockResolvedValueOnce(updates(0));
		expect(await updatesSummary()).toEqual({
			count: 0,
			security: 0,
			rebootRequired: false,
			outside: []
		});
		expect(call).toHaveBeenCalledTimes(3);
	});
});
