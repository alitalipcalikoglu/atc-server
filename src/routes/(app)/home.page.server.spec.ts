import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDisks, fakeNow } from '#lib/server/host/metrics-fake.js';

const monitor = vi.hoisted(() => ({
	agentReady: vi.fn(),
	latestStats: vi.fn(),
	rootDisk: vi.fn()
}));
vi.mock('#lib/server/host/monitor.js', () => monitor);
vi.mock('#lib/server/host/system.js', () => ({
	summarize: () => ({ count: 3, security: 1 }),
	getService: () => Promise.reject(new Error('the page does not read a service'))
}));
vi.mock('#lib/server/backup/backup-selection.js', () => ({
	getPlan: () => ({ enabled: true, cron: '0 3 * * *', checkCron: '0 5 * * 0' })
}));
vi.mock('#lib/server/auth/users.js', () => ({
	getUserById: () => ({ totpEnabled: false }),
	twoFactorSummary: () => ({ totpEnabled: false, recoveryRemaining: 0 })
}));
vi.mock('#lib/server/host/system-updates-view.js', () => ({
	systemUpdatesView: () => Promise.resolve({ updates: { packages: [] }, upgradeJobId: null })
}));
vi.mock('#lib/server/security/security-view.js', () => ({
	cachedFindings: () => Promise.resolve(['firewall_off', 'ssh_password_on'])
}));
const alerts = vi.hoisted(() => ({
	openAlertCount: vi.fn(),
	brokenChannels: vi.fn(() => [] as string[])
}));
vi.mock('#lib/server/notify/notification-view.js', () => alerts);
const panel = vi.hoisted(() => ({
	updateAttention: vi.fn(),
	loadUpdates: vi.fn(() => Promise.resolve({ current: '1.0.0' }))
}));
vi.mock('#lib/server/panel/update-view.js', () => panel);
vi.mock('#lib/server/backup/backup-view.js', () => ({
	backupAttention: () => ['failed'],
	upcoming: () => ['2026-12-19T03:00:00.000Z']
}));
vi.mock('#lib/server/panel/hosted.js', () => ({ hosted: () => Promise.resolve(null) }));
vi.mock('#lib/server/panel/self-usage.js', () => ({ selfUsage: () => Promise.resolve(null) }));
vi.mock('#lib/server/settings.js', () => ({ unreadableSettings: () => ['maintenance'] }));
vi.mock('#lib/server/config.js', () => ({ config: { AGENT_SOCKET: '/run/atc/agent.sock' } }));
vi.mock('#lib/server/panel/setup-status.js', () => ({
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
const run = async (role = 'admin') =>
	(await load({ depends: () => {}, locals: { user: { id: 'u1', role } } } as unknown as Parameters<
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
		// what the setup card's dialogs show, read once with the page
		const dialogs = data as unknown as {
			backupPlan: { enabled: boolean; nextRuns: string[] };
			security: { totpEnabled: boolean };
			caddy: boolean;
			updates: { count: number; security: number } | null;
		};
		expect(dialogs.backupPlan).toMatchObject({
			enabled: true,
			nextRuns: ['2026-12-19T03:00:00.000Z']
		});
		expect(dialogs.security.totpEnabled).toBe(false);
		// regression: what only a closed window shows (Caddy's details, every waiting
		// package, the release list) was prepared and sent with every visit of the page
		expect(dialogs.caddy).toBe(true);
		expect(dialogs.updates).toEqual({ count: 3, security: 1 });
		for (const part of ['updatesView', 'panelUpdates']) expect(data).not.toHaveProperty(part);
		expect(JSON.stringify(data)).not.toContain('packages');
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

	it('keeps what is open on the server from a read-only account', async () => {
		monitor.agentReady.mockReturnValue(true);
		monitor.latestStats.mockReturnValue(fakeNow());
		panel.updateAttention.mockReturnValue({ version: '9.9.9' });
		expect(await run('viewer')).toMatchObject({
			securityFindings: null,
			panelUpdate: null,
			setup: null,
			unreadableSettings: [],
			caddy: false
		});
	});

	it('reports a newer panel release found by the last check', async () => {
		monitor.agentReady.mockReturnValue(false);
		expect((await run()).panelUpdate).toBeNull();
		panel.updateAttention.mockReturnValue({ version: '9.9.9' });
		expect((await run()).panelUpdate).toEqual({ version: '9.9.9' });
	});
});
