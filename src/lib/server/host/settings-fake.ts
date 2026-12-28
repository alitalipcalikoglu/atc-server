// The settings of the server of the browser tests (Server › Settings): kept in memory, so a change
// is there when the page is read again.
import type { Handlers } from '#lib/server/agent/checked.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

const fakeState = {
	hostname: 'atc-demo',
	timezone: 'Etc/UTC',
	ntp: true,
	ntpSynchronized: true,
	network: [
		{
			name: 'enp0s5',
			state: 'up',
			mac: '00:1c:42:5f:a3:21',
			ipv4: ['10.211.55.6/24'],
			ipv6: ['fdb2:2c26:f4e4::21c/64']
		},
		{ name: 'docker0', state: 'down', mac: '02:42:ac:11:00:01', ipv4: ['172.17.0.1/16'], ipv6: [] }
	],
	swap: {
		totalBytes: 4 * 1024 ** 3,
		usedBytes: 120 * 1024 ** 2,
		file: '/swap.img'
	} as OpResult<'system.settings'>['swap'],
	autoUpdates: {
		installed: true,
		enabled: true,
		lastRunAt: '2026-12-16T03:35:02.000Z',
		nextRunAt: '2026-12-17T03:53:52.000Z',
		time: '06:00' as string | null,
		autoReboot: false,
		rebootTime: null as string | null,
		uncovered: ['Docker'],
		rebootRequired: true
	},
	identity: {
		os: 'Ubuntu 22.04.5 LTS',
		supportEnd: '2027-06-01',
		extendedSupportEnd: '2032-04-21',
		extendedSupportName: 'Ubuntu Pro',
		virtualization: 'kvm',
		vendor: 'QEMU',
		product: 'Standard PC'
	},
	dns: { available: true, own: [] as string[], network: ['10.211.55.1'] },
	swappiness: 60,
	memoryGuard: true,
	locale: {
		current: 'en_US.UTF-8',
		all: ['C.UTF-8', 'en_US.UTF-8', 'de_DE.UTF-8', 'tr_TR.UTF-8']
	}
};
const FAKE_RUNS: OpResult<'system.patchRuns'>['runs'] = [
	{ startedAt: '2026-12-16T03:35:01.000Z', result: 'nothing', packages: [], kept: [], error: null },
	{
		startedAt: '2026-12-15T06:44:26.000Z',
		result: 'download',
		packages: [],
		kept: [],
		error: null
	},
	{
		startedAt: '2026-12-15T03:08:26.000Z',
		result: 'installed',
		packages: [{ name: 'sudo', from: '1.9.9-1ubuntu2.7', to: '1.9.9-1ubuntu2.8' }],
		kept: [{ name: 'grub-common', reason: 'config' }],
		error: null
	},
	{
		startedAt: '2026-12-14T03:12:10.000Z',
		result: 'failed',
		packages: [],
		kept: [{ name: 'openssl', reason: 'failed' }],
		error: 'installArchives() failed'
	}
];
const FAKE_ZONES = [
	'Etc/UTC',
	'Europe/Istanbul',
	'Europe/Berlin',
	'America/New_York',
	'Asia/Tokyo'
];

const OK = { ok: true } as const;

export const settingsHandlers: Handlers = {
	'system.settings': () => ({
		...fakeState,
		localTime: new Date().toISOString(),
		timezones: FAKE_ZONES
	}),
	'system.patchRuns': () => ({ runs: FAKE_RUNS }),
	'system.setDns': ({ servers }) => {
		// 192.0.2.0/24 is the documentation range: the servers that never answer
		const silent = servers.filter((s) => s.startsWith('192.0.2.'));
		if (silent.length === 0) fakeState.dns.own = servers;
		return { ok: silent.length === 0, silent };
	},
	'system.setPatchTime': ({ time, reboot, rebootTime }) => {
		Object.assign(fakeState.autoUpdates, { time, autoReboot: reboot, rebootTime });
		return OK;
	},
	'system.setSwappiness': ({ value }) => {
		fakeState.swappiness = value;
		return OK;
	},
	'system.setMemoryGuard': ({ enabled }) => {
		fakeState.memoryGuard = enabled;
		return OK;
	},
	'system.setLocale': ({ locale }) => {
		fakeState.locale.current = locale;
		return OK;
	},
	'system.setTimezone': ({ timezone }) => {
		if (!FAKE_ZONES.includes(timezone))
			throw new AgentError('bad_request', `unknown timezone ${timezone}`);
		fakeState.timezone = timezone;
		return OK;
	},
	'system.setNtp': ({ enabled }) => {
		fakeState.ntp = enabled;
		fakeState.ntpSynchronized = enabled;
		return OK;
	},
	'system.setSwap': ({ sizeBytes }) => {
		fakeState.swap = { totalBytes: sizeBytes, usedBytes: 0, file: sizeBytes ? '/swapfile' : null };
		return { ...OK, totalBytes: sizeBytes };
	},
	'system.setAutoUpdates': ({ enabled }) => {
		fakeState.autoUpdates.enabled = enabled;
		return OK;
	},
	'system.setHostname': ({ hostname }) => {
		fakeState.hostname = hostname;
		return OK;
	},
	'system.poweroff': () => OK
};
