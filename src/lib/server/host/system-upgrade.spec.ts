import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/agent/client.js', () => ({ agent: { call: vi.fn() } }));
vi.mock('#lib/server/agent/stream.js', () => ({ streamOp: vi.fn() }));
vi.mock('#lib/server/host/monitor.js', () => ({ agentReady: () => true }));
vi.mock('#lib/server/config.js', () => ({
	config: { AGENT_SOCKET: '/nonexistent.sock', LOG_LEVEL: 'silent' }
}));

import { runUpgrade } from './system.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

type Call = { op: string; params: unknown; timeoutMs: number | undefined };
type Opts = { timeoutMs?: number; onEvent?: (event: string, data: unknown) => void };
/** An agent whose answers come from `script`, one for each `packages.upgrade`. */
function agentOf(script: ((say: (line: string) => void) => unknown)[]) {
	const calls: Call[] = [];
	const call = ((op: string, params: unknown, opts: Opts = {}) => {
		calls.push({ op, params, timeoutMs: opts.timeoutMs });
		if (op === 'agent.ping') return Promise.resolve({ version: 'x' });
		const step = script.shift();
		if (!step) return Promise.reject(new Error('nothing more was expected'));
		try {
			return Promise.resolve(step((line) => opts.onEvent?.('log', { line })));
		} catch (err) {
			return Promise.reject(err instanceof Error ? err : new Error(String(err)));
		}
	}) as never;
	return { call, calls };
}
const closed = () => {
	throw new AgentError('internal', 'agent connection closed', { unreachable: true, lost: true });
};
const done = { ok: true as const, upgraded: 2, rebootRequired: false };

// audit 2026-12-23: the agent restarting under an upgrade (an update of the panel does that) ended
// the upgrade, and so did the hour the panel waited for it
describe('a package upgrade the panel reads along', () => {
	it('has no time limit of the panel', async () => {
		const a = agentOf([() => done]);
		await expect(runUpgrade(() => undefined, ['curl'], false, a)).resolves.toEqual(done);
		expect(a.calls).toEqual([
			{ op: 'packages.upgrade', params: { packages: ['curl'] }, timeoutMs: UNLIMITED_MS }
		]);
	});

	it('reads on from the line it had when the call is lost with the agent, as often as that happens', async () => {
		const a = agentOf([
			(say) => {
				say('Reading package lists...');
				say('Unpacking curl');
				return closed();
			},
			// the agent was not back for good yet
			closed,
			(say) => {
				say('Setting up curl');
				return done;
			}
		]);
		const lines: string[] = [];
		await expect(
			runUpgrade((l) => lines.push(l), undefined, false, { ...a, pauseMs: 1 })
		).resolves.toEqual(done);
		expect(lines).toEqual(['Reading package lists...', 'Unpacking curl', 'Setting up curl']);
		expect(a.calls.filter((c) => c.op === 'packages.upgrade').map((c) => c.params)).toEqual([
			{},
			{ attach: { after: 2 } },
			{ attach: { after: 2 } }
		]);
		// it waited for the agent to answer before each new try
		expect(a.calls.filter((c) => c.op === 'agent.ping')).toHaveLength(2);
	});

	it('takes over an upgrade that runs already without starting one', async () => {
		const a = agentOf([() => done]);
		await runUpgrade(() => undefined, undefined, true, a);
		expect(a.calls[0].params).toEqual({ attach: { after: 0 } });
	});

	it('says so when the upgrade ended while nobody could be told', async () => {
		const a = agentOf([
			closed,
			() => {
				throw new AgentError('not_found', 'there is no package upgrade to go on reading');
			}
		]);
		await expect(
			runUpgrade(() => undefined, undefined, false, { ...a, pauseMs: 1 })
		).rejects.toThrow(/could not be seen|görülemedi/);
	});

	it("does not ask again after a failure that is the upgrade's own", async () => {
		const a = agentOf([
			() => {
				throw new AgentError('exec_failed', 'apt-get exited with 100');
			}
		]);
		await expect(runUpgrade(() => undefined, undefined, false, a)).rejects.toThrow(
			/exited with 100/
		);
		expect(a.calls).toHaveLength(1);
	});
});
