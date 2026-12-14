// TEST ONLY: deterministic fake monitoring data, used when ATC_E2E_FAKE_STATS=1 (see monitor.ts).
// It is never reached in production because the env var is only set by playwright.config.ts.
import {
	RANGE_MS,
	statsToPoint,
	type DiskInfo,
	type MetricPoint,
	type RangeValue,
	type Stats,
	type SystemInfo
} from '#lib/shared/stats.js';

const GB = 1024 ** 3;
export const FAKE_INTERVAL_MS = 1000;
const BOOT_MS = Date.parse('2026-12-01T00:00:00.000Z');

/** Sample number `n` (any integer); the same n always yields the same sample. */
export function fakeStats(n: number, at = new Date(Date.UTC(2026, 11, 14, 12, 0, n))): Stats {
	const wave = Math.sin(n / 5);
	return {
		at: at.toISOString(),
		cpu: { usagePct: Math.round((35 + 25 * wave) * 10) / 10, cores: [30, 40, 35, 45] },
		memory: {
			totalBytes: 8 * GB,
			usedBytes: Math.round((3 + wave) * GB),
			availableBytes: Math.round((5 - wave) * GB),
			swapTotalBytes: 2 * GB,
			swapUsedBytes: Math.round(0.25 * GB)
		},
		loadavg: [Math.round((0.8 + 0.4 * wave) * 100) / 100, 0.65, 0.5],
		net: [
			{
				iface: 'eth0',
				rxBytesPerSec: Math.round(200_000 + 100_000 * wave),
				txBytesPerSec: Math.round(80_000 + 40_000 * wave),
				rxBytes: 5 * GB,
				txBytes: 2 * GB
			}
		],
		diskIo: {
			readBytesPerSec: Math.round(500_000 + 250_000 * wave),
			writeBytesPerSec: Math.round(900_000 + 300_000 * wave)
		},
		uptimeSec: Math.floor((at.getTime() - BOOT_MS) / 1000),
		processes: 120 + (((n % 5) + 5) % 5)
	};
}

/** Live sample for a wall-clock time: the sample number advances once per second. */
export function fakeNow(now = Date.now()): Stats {
	return fakeStats(Math.floor(now / FAKE_INTERVAL_MS), new Date(now));
}

/** History ending at `now`, with a fixed number of points per range. */
export function fakeHistory(range: RangeValue, now = Date.now(), count = 60): MetricPoint[] {
	const step = RANGE_MS[range] / count;
	return Array.from({ length: count }, (_, i) => {
		const at = new Date(now - (count - i) * step);
		return statsToPoint(fakeStats(i, at));
	});
}

export const fakeDisks: DiskInfo[] = [
	{
		mount: '/',
		device: '/dev/vda1',
		fstype: 'ext4',
		totalBytes: 40 * GB,
		usedBytes: 12 * GB,
		availableBytes: 28 * GB
	},
	{
		mount: '/boot',
		device: '/dev/vda15',
		fstype: 'vfat',
		totalBytes: GB,
		usedBytes: 0.1 * GB,
		availableBytes: 0.9 * GB
	},
	{
		mount: '/srv/data',
		device: '/dev/vdb1',
		fstype: 'xfs',
		totalBytes: 100 * GB,
		usedBytes: 93 * GB,
		availableBytes: 7 * GB
	}
];

export const fakeInfo: SystemInfo = {
	hostname: 'atc-demo',
	os: { id: 'ubuntu', name: 'Ubuntu 24.04 LTS', version: '24.04' },
	kernel: '6.8.0-45-generic',
	arch: 'arm64',
	uptimeSec: 1_000_000,
	bootTime: new Date(BOOT_MS).toISOString(),
	loadavg: [0.8, 0.65, 0.5],
	cpu: { model: 'Fake CPU 3.0 GHz', cores: 4 },
	memory: {
		totalBytes: 8 * GB,
		availableBytes: 5 * GB,
		swapTotalBytes: 2 * GB,
		swapFreeBytes: 1.75 * GB
	}
};
