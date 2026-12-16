import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDisks, fakeNow } from '#lib/server/metrics-fake.js';

const monitor = vi.hoisted(() => ({
	agentReady: vi.fn(),
	latestStats: vi.fn(),
	rootDisk: vi.fn()
}));
vi.mock('#lib/server/monitor.js', () => monitor);
vi.mock('#lib/server/system.js', () => ({
	updatesSummary: () => Promise.resolve({ count: 3, security: 1 })
}));
vi.mock('#lib/server/security-view.js', () => ({
	cachedFindings: () => Promise.resolve(['firewall_off', 'ssh_password_on'])
}));
const alerts = vi.hoisted(() => ({ openAlertCount: vi.fn() }));
vi.mock('#lib/server/notification-view.js', () => alerts);
const panel = vi.hoisted(() => ({ updateAttention: vi.fn() }));
vi.mock('#lib/server/update-view.js', () => panel);
vi.mock('#lib/server/backup-view.js', () => ({ backupAttention: () => ['failed'] }));
vi.mock('#lib/server/self-usage.js', () => ({ selfUsage: () => Promise.resolve(null) }));
vi.mock('#lib/server/config.js', () => ({ config: { AGENT_SOCKET: '/run/atc/agent.sock' } }));
vi.mock('#lib/server/setup-status.js', () => ({
	setupStatus: () => Promise.resolve({ checks: [] })
}));

const { load } = await import('./+page.server.js');
type Data = {
	uptimeSeconds: number;
	cores: number;
	disk: { total: number; usedPercent: number };
	securityFindings: number | null;
	backupIssues: string[];
	openAlerts: number;
	panelUpdate: { version: string } | null;
	install: { agentUp: boolean; agentSocketPath: string };
};
const run = async () =>
	(await load({ depends: () => {}, locals: { user: { id: 'u1' } } } as unknown as Parameters<
		typeof load
	>[0])) as unknown as Data;

describe('home load', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		alerts.openAlertCount.mockReturnValue(0);
		panel.updateAttention.mockReturnValue(null);
		monitor.rootDisk.mockResolvedValue({ total: 100, free: 50, usedPercent: 50 });
	});

	it('agent up: uses agent stats and the root disk', async () => {
		const stats = fakeNow();
		monitor.agentReady.mockReturnValue(true);
		monitor.latestStats.mockReturnValue(stats);
		const root = fakeDisks.find((d) => d.mount === '/')!;
		monitor.rootDisk.mockResolvedValue({
			total: root.totalBytes,
			free: root.availableBytes,
			usedPercent: 30
		});
		const data = await run();
		expect(data.install.agentUp).toBe(true);
		expect(data.securityFindings).toBe(2);
		expect(data.backupIssues).toEqual(['failed']);
		expect(data.openAlerts).toBe(0);
		expect(data.uptimeSeconds).toBe(stats.uptimeSec);
		expect(data.cores).toBe(stats.cpu.cores.length);
		expect(data.disk.total).toBe(root.totalBytes);
		expect(data.disk.usedPercent).toBe(30);
	});

	it('agent down: falls back to local os values and reports the agent as down', async () => {
		monitor.agentReady.mockReturnValue(false);
		const data = await run();
		expect(data.install.agentUp).toBe(false);
		expect(data.securityFindings).toBeNull();
		expect(data.install.agentSocketPath).toBe('/run/atc/agent.sock');
		expect(data.disk.total).toBeGreaterThan(0);
		expect(data.cores).toBeGreaterThan(0);
		// the root disk never needs the agent
		expect(monitor.rootDisk).toHaveBeenCalledTimes(1);
	});

	it('reports the number of open warning and critical alerts', async () => {
		monitor.agentReady.mockReturnValue(false);
		alerts.openAlertCount.mockReturnValue(3);
		expect((await run()).openAlerts).toBe(3);
	});

	it('reports a newer panel release found by the last check', async () => {
		monitor.agentReady.mockReturnValue(false);
		expect((await run()).panelUpdate).toBeNull();
		panel.updateAttention.mockReturnValue({ version: '9.9.9' });
		expect((await run()).panelUpdate).toEqual({ version: '9.9.9' });
	});
});
