import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
vi.mock('#lib/server/host/monitor.js', () => ({ agentReady: () => true }));
vi.mock('#lib/server/config.js', () => ({
	config: { AGENT_SOCKET: '/nonexistent.sock', LOG_LEVEL: 'silent' }
}));
vi.stubEnv('ATC_E2E_FAKE_STATS', '1');

const system = await import('./system.js');
const fakeMod = await import('./system-fake.js');

describe('system adapter', () => {
	beforeEach(() => fakeMod.resetFakeSystem());

	it('refuses stop/disable on protected units and leaves them running', async () => {
		await expect(system.serviceAction('atc-agent.service', 'stop')).rejects.toThrow(/protected/);
		await expect(system.serviceAction('atc-panel.service', 'disable')).rejects.toThrow(/protected/);
		const agent = (await system.listServices()).find((s) => s.name === 'atc-agent.service');
		expect(agent?.active).toBe('active');
	});

	it('flips the fake state on stop and start', async () => {
		await system.serviceAction('ssh.service', 'stop');
		expect((await system.getService('ssh.service')).active).toBe('inactive');
		await system.serviceAction('ssh.service', 'start');
		expect((await system.getService('ssh.service')).active).toBe('active');
	});

	it('sorts processes and removes a killed one', async () => {
		const byCpu = await system.listProcesses('cpu', 'desc', 100);
		expect(byCpu[0].cpuPct).toBeGreaterThanOrEqual(byCpu[1].cpuPct);
		const byMem = await system.listProcesses('mem', 'desc', 100);
		expect(byMem[0].memPct).toBeGreaterThanOrEqual(byMem[1].memPct);
		expect(await system.listProcesses('cpu', 'desc', 3)).toHaveLength(3);
		// any column ranks in the agent now: the smallest pid comes first when asked ascending
		const byPid = await system.listProcesses('pid', 'asc', 100);
		expect(byPid[0].pid).toBeLessThan(byPid[1].pid);
		await system.killProcess(byCpu[0].pid, 'TERM');
		expect(
			(await system.listProcesses('cpu', 'desc', 100)).some((p) => p.pid === byCpu[0].pid)
		).toBe(false);
	});

	it('filters the journal by unit, priority and text', async () => {
		const unit = await system.queryJournal({ unit: 'ssh.service', lines: 2000, boot: false });
		expect(unit.entries.length).toBeGreaterThan(0);
		expect(unit.entries.every((e) => e.unit === 'ssh.service')).toBe(true);
		const errors = await system.queryJournal({ priority: 3, lines: 2000, boot: false });
		expect(errors.entries.every((e) => e.priority <= 3)).toBe(true);
		const text = await system.queryJournal({ grep: 'number 7', lines: 2000, boot: false });
		expect(text.entries.every((e) => e.message.includes('number 7'))).toBe(true);
		expect((await system.queryJournal({ lines: 100, boot: false })).entries).toHaveLength(100);
	});

	it('summarizes the updates and reports one security package', async () => {
		expect(await system.updatesSummary()).toEqual({
			count: 4,
			security: 1,
			rebootRequired: expect.any(Boolean) as boolean,
			outside: []
		});
	});

	it('streams the upgrade as lines and counts it', async () => {
		const lines: string[] = [];
		await system.runUpgrade((l) => lines.push(l));
		expect(lines.length).toBeGreaterThan(4);
		expect(fakeMod.fakeUpgradeCount()).toBe(1);
	});

	it('tells the update hooks when an upgrade finished, so its warning resolves at once', async () => {
		let called = 0;
		system.updateHooks.finished.push(() => {
			called += 1;
		});
		await system.runUpgrade(() => undefined);
		await new Promise((r) => setTimeout(r, 0));
		expect(called).toBe(1);
		system.updateHooks.finished.length = 0;
	});

	it('follows the journal until stopped', async () => {
		vi.useFakeTimers();
		const seen: string[] = [];
		const stop = system.followJournal({}, (e) => seen.push(e.message));
		await vi.advanceTimersByTimeAsync(3000);
		stop();
		const told = seen.length;
		await vi.advanceTimersByTimeAsync(3000);
		vi.useRealTimers();
		expect(told).toBeGreaterThan(0);
		expect(seen).toHaveLength(told);
	});
});
