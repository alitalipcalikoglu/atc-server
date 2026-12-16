import { beforeEach, describe, expect, it, vi } from 'vitest';

const system = vi.hoisted(() => ({
	agentReady: vi.fn(),
	listServices: vi.fn(),
	listProcesses: vi.fn(),
	queryJournal: vi.fn(),
	listUpdates: vi.fn()
}));
vi.mock('#lib/server/system.js', () => ({ ...system, APT_JOB: 'apt.upgrade' }));
vi.mock('#lib/server/config.js', () => ({ config: { AGENT_SOCKET: '/run/atc/agent.sock' } }));
vi.mock('#lib/server/audit.js', () => ({ audit: vi.fn() }));
vi.mock('#lib/server/auth/sessions.js', () => ({ sudoActive: () => true }));
vi.mock('#lib/server/service-form.js', () => ({ serviceActionHandler: vi.fn() }));
vi.mock('#lib/server/log-actions.js', () => ({ journalClearAction: vi.fn() }));
vi.mock('#lib/server/log-maintenance.js', () => ({
	logUsage: () => Promise.resolve({ appsBytes: 0, dockerBytes: 0, journalBytes: 48 * 1024 * 1024 })
}));

const { load } = await import('./+page.server.js');
type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;
const run = async (query = '') =>
	(await load({
		url: new URL(`http://x/services${query}`),
		locals: { session: {} },
		depends: () => {}
	} as unknown as Parameters<typeof load>[0])) as Data;

describe('/services load', () => {
	beforeEach(() => vi.resetAllMocks());

	it('agent down: no agent calls', async () => {
		system.agentReady.mockReturnValue(false);
		const data = await run('?tab=processes');
		expect(data).toMatchObject({ agentUp: false, tab: 'processes', processes: null });
		expect(system.listProcesses).not.toHaveBeenCalled();
	});

	it('defaults to the services tab and loads only the services', async () => {
		system.agentReady.mockReturnValue(true);
		system.listServices.mockResolvedValue([{ name: 'ssh.service' }]);
		const data = await run('?tab=bogus');
		expect(data.tab).toBe('services');
		expect(data.services).toHaveLength(1);
		expect(system.listProcesses).not.toHaveBeenCalled();
		expect(system.queryJournal).not.toHaveBeenCalled();
	});

	it('processes: passes the sort, limit 100', async () => {
		system.agentReady.mockReturnValue(true);
		system.listProcesses.mockResolvedValue([]);
		const data = await run('?tab=processes&sort=mem');
		expect(data.sort).toBe('mem');
		expect(system.listProcesses).toHaveBeenCalledWith('mem', 'desc', 100);
	});

	it('journal: parses the filter, ignores empty and invalid values', async () => {
		system.agentReady.mockReturnValue(true);
		system.queryJournal.mockResolvedValue({ entries: [], cursor: null });
		await run('?tab=journal&unit=ssh.service&priority=3&lines=500&grep=fail&boot=1');
		expect(system.queryJournal).toHaveBeenLastCalledWith({
			unit: 'ssh.service',
			priority: 3,
			grep: 'fail',
			lines: 500,
			boot: true
		});
		await run('?tab=journal&unit=&priority=&lines=7&grep=&boot=0&unit=bad%20unit');
		expect(system.queryJournal).toHaveBeenLastCalledWith({
			unit: undefined,
			priority: undefined,
			grep: undefined,
			lines: 100,
			boot: false
		});
	});

	it('updates: loads the list without refreshing the index', async () => {
		system.agentReady.mockReturnValue(true);
		system.listUpdates.mockResolvedValue({ packages: [], checkedAt: 'x', rebootRequired: false });
		const data = await run('?tab=updates');
		expect(system.listUpdates).toHaveBeenCalledWith(false);
		expect(data.updates).toMatchObject({ packages: [] });
	});

	it('an agent failure becomes loadError, not a 500', async () => {
		system.agentReady.mockReturnValue(true);
		system.listServices.mockRejectedValue(new Error('agent socket unavailable'));
		const data = await run();
		expect(data.loadError).toBe('agent socket unavailable');
		expect(data.services).toBeNull();
	});
});
