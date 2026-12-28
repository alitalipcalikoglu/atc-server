import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDisks, fakeInfo, fakeNow } from '#lib/server/host/metrics-fake.js';

const monitor = vi.hoisted(() => ({
	agentReady: vi.fn(),
	latestStats: vi.fn(),
	loadDisks: vi.fn(),
	loadInfo: vi.fn()
}));
vi.mock('#lib/server/host/monitor.js', () => monitor);
vi.mock('#lib/server/config.js', () => ({
	config: { AGENT_SOCKET: '/run/atc/agent.sock', LOG_LEVEL: 'silent' }
}));
vi.mock('#lib/server/panel/self.js', () => ({ loadSelf: vi.fn(() => Promise.resolve(null)) }));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: vi.fn() }));
const settings = vi.hoisted(() => ({ loadSystemSettings: vi.fn() }));
vi.mock('#lib/server/host/system-settings.js', () => settings);
vi.mock('#lib/server/host/system-settings-actions.js', () => ({
	timezoneAction: vi.fn(),
	ntpAction: vi.fn(),
	dnsAction: vi.fn(),
	patchTimeAction: vi.fn(),
	memoryGuardAction: vi.fn(),
	swappinessAction: vi.fn(),
	localeAction: vi.fn(),
	hostnameAction: vi.fn(),
	noteAction: vi.fn(),
	publicIpAction: vi.fn(),
	swapAction: vi.fn(),
	autoUpdatesAction: vi.fn(),
	rebootAction: vi.fn(),
	powerOffAction: vi.fn(),
	quotaEnableAction: vi.fn()
}));

vi.mock('#lib/server/host/remote-disks.js', () => ({ listRemoteDisks: () => Promise.resolve([]) }));
vi.mock('#lib/server/platform/maintenance-settings.js', () => ({
	getMaintenance: () => ({ metricsDays: 30 })
}));
vi.mock('#lib/server/host/disk-quota.js', () => ({ quotaStatus: () => Promise.resolve(null) }));
vi.mock('#lib/server/vpn/actions.js', () => ({ vpnActions: {} }));
vi.mock('#lib/server/vpn/view.js', () => ({ loadVpn: vi.fn() }));
const order = vi.hoisted(() => [] as string[]);
vi.mock('#lib/server/host/system-updates-view.js', () => ({
	systemUpdatesView: () => {
		order.push('updates');
		return Promise.resolve({ updates: { packages: [] }, upgradeJobId: null });
	}
}));
// the tasks tab reads the database: the page's other tabs are tested here
vi.mock('#lib/server/host/task-actions.js', () => ({
	loadTasks: vi.fn(),
	taskActions: {}
}));
vi.mock('#lib/server/host/remote-disk-actions.js', () => ({
	diskSaveAction: vi.fn(),
	diskReconnectAction: vi.fn(),
	diskRemoveAction: vi.fn()
}));

const { load } = await import('./+page.server.js');
type Data = Exclude<Awaited<ReturnType<typeof load>>, void>;
const run = async (query = '') =>
	(await load({
		url: new URL(`http://x/server${query}`),
		depends: () => {},
		locals: { user: { role: 'admin' } }
	} as unknown as Parameters<typeof load>[0])) as Data;

describe('/server load', () => {
	beforeEach(() => vi.resetAllMocks());

	it('agent down: no agent calls, socket path for the alert', async () => {
		monitor.agentReady.mockReturnValue(false);
		const data = await run();
		expect(data).toMatchObject({
			tab: 'overview',
			agentUp: false,
			socketPath: '/run/atc/agent.sock',
			stats: null,
			info: null,
			disks: null
		});
		expect(monitor.loadInfo).not.toHaveBeenCalled();
		expect(monitor.loadDisks).not.toHaveBeenCalled();
		expect(monitor.latestStats).not.toHaveBeenCalled();
	});

	it('agent up, overview: loads stats and system info only', async () => {
		monitor.agentReady.mockReturnValue(true);
		monitor.latestStats.mockReturnValue(fakeNow());
		monitor.loadInfo.mockResolvedValue(fakeInfo);
		const data = await run();
		expect(data.agentUp).toBe(true);
		expect(data.info).toEqual(fakeInfo);
		expect(data.disks).toBeNull();
		expect(monitor.loadDisks).not.toHaveBeenCalled();
	});

	it('agent up, disks tab: loads the disks only', async () => {
		monitor.agentReady.mockReturnValue(true);
		monitor.loadDisks.mockResolvedValue(fakeDisks);
		const data = await run('?tab=disks');
		expect(data.tab).toBe('disks');
		expect(data.disks).toEqual(fakeDisks);
		expect(data.info).toBeNull();
		expect(monitor.loadInfo).not.toHaveBeenCalled();
	});

	it('unknown tab falls back to overview', async () => {
		monitor.agentReady.mockReturnValue(false);
		expect((await run('?tab=bogus')).tab).toBe('overview');
	});

	it('settings tab loads the clock settings only there', async () => {
		monitor.agentReady.mockReturnValue(true);
		monitor.latestStats.mockReturnValue(fakeNow());
		settings.loadSystemSettings.mockResolvedValue({
			hostname: 'atc-demo',
			timezone: 'Etc/UTC',
			ntp: true,
			ntpSynchronized: true,
			localTime: '2026-12-15T00:00:00.000Z',
			timezones: ['Etc/UTC']
		});
		const data = await run('?tab=settings');
		expect(data.tab).toBe('settings');
		expect(data.settings).toMatchObject({ timezone: 'Etc/UTC' });
		expect(monitor.loadDisks).not.toHaveBeenCalled();
		expect(monitor.loadInfo).not.toHaveBeenCalled();
		const overview = await run();
		expect(overview.settings).toBeNull();
	});

	// regression: the settings tab waited for the settings before it asked for the
	// update list; the two agent reads now run side by side
	it('settings tab: starts both reads before either answers', async () => {
		monitor.agentReady.mockReturnValue(true);
		order.length = 0;
		let answer!: (v: unknown) => void;
		settings.loadSystemSettings.mockImplementation(() => {
			order.push('settings');
			return new Promise((ok) => (answer = ok));
		});
		const page = run('?tab=settings');
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['settings', 'updates']);
		answer({});
		expect((await page).updatesView).not.toBeNull();
	});
});
