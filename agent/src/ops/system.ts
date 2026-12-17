import os from 'node:os';
import { access, readFile, stat, statfs, writeFile } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { hostSettings, parseRebootTime, patchTime } from './host-settings.ts';
import { mountPath, remoteDiskNames } from './remote-disks.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { PROTOCOL_VERSION } from '../../../src/lib/shared/agent/protocol.ts';
import { AGENT_VERSION } from '../version.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';

const startedAt = Date.now();

defineOp('agent.ping', () =>
	Promise.resolve({
		version: AGENT_VERSION,
		protocol: PROTOCOL_VERSION,
		pid: process.pid,
		uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
	})
);

function parseOsRelease(text: string): { id: string; name: string; version: string } {
	const kv = new Map<string, string>();
	for (const line of text.split('\n')) {
		const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
		if (m) kv.set(m[1]!, m[2]!.replace(/^"(.*)"$/, '$1'));
	}
	return {
		id: kv.get('ID') ?? 'linux',
		name: kv.get('NAME') ?? 'Linux',
		version: kv.get('VERSION_ID') ?? ''
	};
}

function parseMeminfo(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of text.split('\n')) {
		const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
		if (m) out[m[1]!] = Number(m[2]) * 1024;
	}
	return out;
}

const ARM_IMPLEMENTERS: Record<string, string> = {
	'41': 'ARM',
	'61': 'Apple',
	'51': 'Qualcomm',
	'43': 'Cavium',
	'48': 'HiSilicon',
	c0: 'Ampere'
};
const ARM_PARTS: Record<string, string> = {
	d03: 'Cortex-A53',
	d07: 'Cortex-A57',
	d08: 'Cortex-A72',
	d09: 'Cortex-A73',
	d0a: 'Cortex-A75',
	d0b: 'Cortex-A76',
	d0c: 'Neoverse-N1',
	d0d: 'Cortex-A77',
	d40: 'Neoverse-V1',
	d41: 'Cortex-A78',
	d49: 'Neoverse-N2',
	d4f: 'Neoverse-V2'
};

// os.cpus() reports an empty model on many arm64 kernels; fall back to /proc/cpuinfo.
export function cpuModel(fromOs: string | undefined, cpuinfo: string): string {
	if (fromOs && fromOs.trim()) return fromOs.trim();
	for (const key of ['model name', 'Model', 'Hardware', 'cpu model']) {
		const m = new RegExp(`^${key}\\s*:\\s*(.+)$`, 'm').exec(cpuinfo);
		if (m?.[1] && m[1].trim() !== '0') return m[1].trim();
	}
	// arm64 kernels expose only implementer/part ids.
	const impl = /^CPU implementer\s*:\s*0x([0-9a-f]+)/im.exec(cpuinfo)?.[1];
	const part = /^CPU part\s*:\s*0x([0-9a-f]+)/im.exec(cpuinfo)?.[1];
	if (impl) {
		const vendor = ARM_IMPLEMENTERS[impl.toLowerCase()] ?? `ARM 0x${impl}`;
		const core = part ? ARM_PARTS[part.toLowerCase().padStart(3, '0')] : undefined;
		return core ? `${vendor} ${core}` : `${vendor} (aarch64)`;
	}
	return 'unknown';
}

defineOp('system.info', async () => {
	const [osRelease, meminfo, cpuinfo] = await Promise.all([
		readFile('/etc/os-release', 'utf8').catch(() => ''),
		readFile('/proc/meminfo', 'utf8').catch(() => ''),
		readFile('/proc/cpuinfo', 'utf8').catch(() => '')
	]);
	const mem = parseMeminfo(meminfo);
	const uptimeSec = Math.floor(os.uptime());
	const [l1, l5, l15] = os.loadavg();
	const cpus = os.cpus();
	return {
		hostname: os.hostname(),
		os: parseOsRelease(osRelease),
		kernel: os.release(),
		arch: os.arch(),
		uptimeSec,
		bootTime: new Date(Date.now() - uptimeSec * 1000).toISOString(),
		loadavg: [l1 ?? 0, l5 ?? 0, l15 ?? 0],
		cpu: { model: cpuModel(cpus[0]?.model, cpuinfo), cores: cpus.length },
		memory: {
			totalBytes: mem.MemTotal ?? os.totalmem(),
			availableBytes: mem.MemAvailable ?? os.freemem(),
			swapTotalBytes: mem.SwapTotal ?? 0,
			swapFreeBytes: mem.SwapFree ?? 0
		}
	};
});

// Real filesystems only: skip pseudo, tmpfs and snap loop mounts.
const SKIP_FSTYPES = new Set([
	'proc',
	'sysfs',
	'devtmpfs',
	'devpts',
	'tmpfs',
	'cgroup',
	'cgroup2',
	'securityfs',
	'pstore',
	'efivarfs',
	'bpf',
	'debugfs',
	'tracefs',
	'configfs',
	'fusectl',
	'mqueue',
	'hugetlbfs',
	'autofs',
	'binfmt_misc',
	'squashfs',
	'overlay',
	'nsfs',
	'ramfs',
	'rpc_pipefs',
	'fuse.lxcfs',
	'fuse.portal'
]);

export function parseMounts(text: string): { device: string; mount: string; fstype: string }[] {
	const out: { device: string; mount: string; fstype: string }[] = [];
	const seen = new Set<string>();
	for (const line of text.split('\n')) {
		const [device, rawMount, fstype] = line.split(' ');
		if (!device || !rawMount || !fstype) continue;
		if (SKIP_FSTYPES.has(fstype)) continue;
		const mount = rawMount.replace(/\\040/g, ' ');
		if (mount.startsWith('/snap/') || mount.startsWith('/var/lib/docker/')) continue;
		if (seen.has(mount)) continue;
		seen.add(mount);
		out.push({ device, mount, fstype });
	}
	return out;
}

defineOp('system.disks', async () => {
	// the panel's remote disks have their own list; statfs on a dead one would hang here
	const remote = new Set((await remoteDiskNames()).map(mountPath));
	const mounts = parseMounts(await readFile('/proc/mounts', 'utf8')).filter(
		(m) => !remote.has(m.mount)
	);
	const disks = await Promise.all(
		mounts.map(async (m) => {
			try {
				const s = await statfs(m.mount);
				const total = Number(s.blocks) * s.bsize;
				const avail = Number(s.bavail) * s.bsize;
				const free = Number(s.bfree) * s.bsize;
				return { ...m, totalBytes: total, usedBytes: total - free, availableBytes: avail };
			} catch {
				return null;
			}
		})
	);
	return { disks: disks.filter((d): d is NonNullable<typeof d> => d !== null && d.totalBytes > 0) };
});

// ---- clock and identity --------------------------------------------------------------------------
/** `timedatectl show` output → key/value map. */
export function parseTimedatectl(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim();
	}
	return out;
}

const listTimezones = async (): Promise<string[]> =>
	(await exec('timedatectl', ['list-timezones'], { timeoutMs: 10_000 })).stdout
		.split('\n')
		.filter((z) => z.length > 0);

/** `ip -j addr` → the interfaces worth showing: no loopback, no container veth pairs. */
export function parseIpAddr(jsonText: string): OpResult<'system.settings'>['network'] {
	type Raw = {
		ifname: string;
		operstate?: string;
		address?: string;
		link_type?: string;
		addr_info?: { family: string; local: string; prefixlen: number; scope?: string }[];
	};
	let list: Raw[];
	try {
		list = JSON.parse(jsonText) as Raw[];
	} catch {
		return [];
	}
	return list
		.filter((i) => i.link_type !== 'loopback' && !i.ifname.startsWith('veth'))
		.map((i) => ({
			name: i.ifname,
			state: (i.operstate ?? 'UNKNOWN').toLowerCase(),
			mac: i.address ?? null,
			ipv4: (i.addr_info ?? [])
				.filter((a) => a.family === 'inet')
				.map((a) => `${a.local}/${a.prefixlen}`),
			ipv6: (i.addr_info ?? [])
				.filter((a) => a.family === 'inet6' && a.scope !== 'link')
				.map((a) => `${a.local}/${a.prefixlen}`)
		}));
}

/** /proc/swaps → totals in bytes and the first swap file (not partition), if any. */
export function parseProcSwaps(text: string): OpResult<'system.settings'>['swap'] {
	let totalBytes = 0;
	let usedBytes = 0;
	let file: string | null = null;
	for (const line of text.split('\n').slice(1)) {
		const parts = line.trim().split(/\s+/);
		if (parts.length < 4) continue;
		const [name, type, size, used] = parts;
		totalBytes += Number(size) * 1024;
		usedBytes += Number(used) * 1024;
		if (type === 'file' && !file && name) file = name;
	}
	return { totalBytes, usedBytes, file };
}

const AUTO_UPGRADES = '/etc/apt/apt.conf.d/20auto-upgrades';
export function parseAutoUpgrades(text: string): boolean {
	return /APT::Periodic::Unattended-Upgrade\s+"1"/.test(text);
}

/** `Unattended-Upgrade::Automatic-Reboot` in `apt-config dump`; absent means off. */
export function parseAutoReboot(text: string): boolean {
	return /^Unattended-Upgrade::Automatic-Reboot\s+"(true|1|yes)";/im.test(text);
}
/** `busctl -j` prints `{"type":"t","data":<microseconds>}`; a stopped timer answers 0. */
export function parseTimerNext(text: string): string | null {
	const us = Number(/"data"\s*:\s*(\d+)/.exec(text)?.[1] ?? 0);
	// "never" is the largest 64-bit value, far outside what a date can hold
	return us > 0 && us < 8.64e18 ? new Date(us / 1000).toISOString() : null;
}
const DAILY_TIMER = '/org/freedesktop/systemd1/unit/apt_2ddaily_2dupgrade_2etimer';
const exists = (path: string): Promise<boolean> =>
	access(path).then(
		() => true,
		() => false
	);

async function autoUpdates(): Promise<OpResult<'system.settings'>['autoUpdates']> {
	const [auto, installed, conf, next, last, rebootRequired, time] = await Promise.all([
		readFile(AUTO_UPGRADES, 'utf8').catch(() => ''),
		exists('/usr/bin/unattended-upgrade'),
		exec('apt-config', ['dump'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '' })),
		exec(
			'busctl',
			[
				'-j',
				'get-property',
				'org.freedesktop.systemd1',
				DAILY_TIMER,
				'org.freedesktop.systemd1.Timer',
				'NextElapseUSecRealtime'
			],
			{ timeoutMs: 10_000 }
		).catch(() => ({ stdout: '' })),
		stat('/var/lib/apt/periodic/unattended-upgrades-stamp').catch(() => null),
		exists('/var/run/reboot-required'),
		patchTime()
	]);
	const enabled = parseAutoUpgrades(auto);
	return {
		installed,
		enabled,
		lastRunAt: last?.mtime.toISOString() ?? null,
		nextRunAt: installed && enabled ? parseTimerNext(next.stdout) : null,
		time,
		autoReboot: parseAutoReboot(conf.stdout),
		rebootTime: parseRebootTime(conf.stdout),
		rebootRequired
	};
}

/** distro-info's CSV → the support dates of one release; unknown releases have none. */
export function parseSupportDates(
	csv: string,
	series: string
): { supportEnd: string | null; extendedSupportEnd: string | null } {
	const [head, ...rows] = csv.split('\n').map((l) => l.trim().split(','));
	const row = series ? rows.find((r) => r[head?.indexOf('series') ?? -1] === series) : undefined;
	const date = (column: string): string | null => {
		const value = row?.[head?.indexOf(column) ?? -1];
		return value && /^\d{4}-\d\d-\d\d$/.test(value) ? value : null;
	};
	return { supportEnd: date('eol-server') ?? date('eol'), extendedSupportEnd: date('eol-esm') };
}

/** Firmware fields that board makers leave at their template value say nothing. */
export function dmiValue(text: string): string | null {
	const v = text.trim();
	return !v ||
		/^(to be filled|default string|system (product|manufacturer)|not specified|none$)/i.test(v)
		? null
		: v;
}

async function identity(): Promise<OpResult<'system.settings'>['identity']> {
	const read = (path: string) => readFile(path, 'utf8').catch(() => '');
	const [release, csv, vendor, product, virt] = await Promise.all([
		read('/etc/os-release'),
		read('/usr/share/distro-info/ubuntu.csv'),
		read('/sys/class/dmi/id/sys_vendor'),
		read('/sys/class/dmi/id/product_name'),
		// exits with 1 and prints "none" on a physical machine
		exec('systemd-detect-virt', [], { timeoutMs: 10_000, okCodes: [0, 1] }).catch(() => null)
	]);
	const field = (key: string) =>
		new RegExp(`^${key}="?([^"\\n]*)"?$`, 'm').exec(release)?.[1]?.trim() ?? '';
	const kind = virt?.stdout.trim() ?? '';
	return {
		os: field('PRETTY_NAME') || `${field('NAME')} ${field('VERSION_ID')}`.trim() || 'Linux',
		...parseSupportDates(csv, field('VERSION_CODENAME')),
		virtualization: kind && kind !== 'none' ? kind : null,
		vendor: dmiValue(vendor),
		product: dmiValue(product)
	};
}

defineOp('system.settings', async () => {
	const [td, zones, ip, swaps, auto, self, host] = await Promise.all([
		exec('timedatectl', ['show'], { timeoutMs: 10_000 }),
		listTimezones().catch(() => [] as string[]),
		exec('ip', ['-j', 'addr'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '[]' })),
		readFile('/proc/swaps', 'utf8').catch(() => ''),
		autoUpdates(),
		identity(),
		hostSettings()
	]);
	const kv = parseTimedatectl(td.stdout);
	return {
		hostname: os.hostname(),
		timezone: kv.Timezone ?? 'Etc/UTC',
		ntp: kv.NTP === 'yes',
		ntpSynchronized: kv.NTPSynchronized === 'yes',
		localTime: new Date().toISOString(),
		timezones: zones,
		network: parseIpAddr(ip.stdout),
		swap: parseProcSwaps(swaps),
		autoUpdates: auto,
		identity: self,
		...host
	};
});

/** Where the next swap file goes: never the name in use, so the old one can stay on meanwhile. */
export const nextSwapFile = (current: string | null): string =>
	current === '/swapfile' ? '/swapfile2' : '/swapfile';

/** fstab without the swap lines of `drop`, plus one for `add`. */
export function fstabWithSwap(fstab: string, drop: (string | null)[], add: string | null): string {
	const kept = fstab
		.split('\n')
		.filter((l) => !drop.includes(l.trim().split(/\s+/)[0] ?? ''))
		.join('\n')
		.replace(/\n+$/, '');
	return `${kept}\n${add ? `${add} none swap sw 0 0\n` : ''}`;
}

/** Left free on the disk and in memory by a swap change. */
const SWAP_MARGIN = 512 * 1024 ** 2;
const mb = (bytes: number): string => `${Math.round(bytes / 1024 ** 2)} MB`;
const swapOff = (file: string) => exec('swapoff', [file], { timeoutMs: 25 * 60_000 });
const removeFile = (file: string) => exec('rm', ['-f', file], { timeoutMs: 60_000 });

// Any swap file can be replaced, whatever the installer called it; a swap partition is left alone.
// The new file is in use before the old one is turned off: its pages need somewhere to go, and a
// failure leaves the server with the swap it had.
defineOp('system.setSwap', async ({ sizeBytes }) => {
	const current = parseProcSwaps(await readFile('/proc/swaps', 'utf8').catch(() => ''));
	const old = current.file;
	const next = sizeBytes > 0 ? nextSwapFile(old) : null;
	if (next) {
		const disk = await statfs('/');
		const free = disk.bavail * disk.bsize;
		if (free < sizeBytes + SWAP_MARGIN)
			throw new AgentError(
				'conflict',
				`not enough disk space: ${mb(sizeBytes + SWAP_MARGIN)} needed, ${mb(free)} free`
			);
		await removeFile(next);
		try {
			await exec('fallocate', ['-l', String(sizeBytes), next], { timeoutMs: 600_000 });
			await exec('chmod', ['600', next], { timeoutMs: 10_000 });
			await exec('mkswap', [next], { timeoutMs: 120_000 });
			await exec('swapon', [next], { timeoutMs: 120_000 });
		} catch (e) {
			await removeFile(next);
			throw e;
		}
	} else if (old) {
		const free = parseMeminfo(await readFile('/proc/meminfo', 'utf8')).MemAvailable ?? 0;
		if (free < current.usedBytes + SWAP_MARGIN)
			throw new AgentError(
				'conflict',
				`not enough free memory to turn swap off: ${mb(current.usedBytes)} of swap is in use, ${mb(free)} of memory is free`
			);
	}
	if (old) {
		try {
			await swapOff(old);
		} catch (e) {
			if (next) {
				await swapOff(next);
				await removeFile(next);
			}
			throw e;
		}
	}
	const fstab = await readFile('/etc/fstab', 'utf8').catch(() => '');
	await writeFile('/etc/fstab', fstabWithSwap(fstab, [old, next], next));
	if (old) await removeFile(old);
	return { ok: true as const, totalBytes: sizeBytes };
});

defineOp('system.setAutoUpdates', async ({ enabled }) => {
	await access('/usr/bin/unattended-upgrade').catch(() => {
		throw new AgentError('not_found', 'unattended-upgrades is not installed');
	});
	const v = enabled ? '1' : '0';
	await writeFile(
		AUTO_UPGRADES,
		`APT::Periodic::Update-Package-Lists "${v}";\nAPT::Periodic::Unattended-Upgrade "${v}";\n`
	);
	return { ok: true as const };
});

const CGROUP = '/sys/fs/cgroup/system.slice';
const cpuSamples = new Map<string, { at: number; usec: number }>();
/** One unit's cgroup accounting; a missing cgroup means the unit is not running. */
async function unitUsage(unit: string) {
	const dir = `${CGROUP}/${unit}`;
	const memory = await readFile(`${dir}/memory.current`, 'utf8').catch(() => null);
	if (memory === null) return { unit, running: false, memoryBytes: 0, cpuPct: 0 };
	const sample = async () => {
		const stat = await readFile(`${dir}/cpu.stat`, 'utf8').catch(() => '');
		return { at: Date.now(), usec: Number(/^usage_usec (\d+)/m.exec(stat)?.[1] ?? 0) };
	};
	let prev = cpuSamples.get(unit);
	if (!prev) {
		// no earlier sample: take one now and measure over a short window
		prev = await sample();
		await new Promise((r) => setTimeout(r, 300));
	}
	const { at: now, usec } = await sample();
	cpuSamples.set(unit, { at: now, usec });
	const cpuPct =
		now > prev.at
			? Math.max(0, Math.round(((usec - prev.usec) / ((now - prev.at) * 1000)) * 1000) / 10)
			: 0;
	return { unit, running: true, memoryBytes: Number(memory.trim()) || 0, cpuPct };
}

defineOp('system.selfUsage', async ({ units, paths }) => {
	const [u, p] = await Promise.all([
		Promise.all(units.map(unitUsage)),
		Promise.all(
			paths.map(async (path) => {
				const r = await exec('du', ['-sb', '--', path], {
					timeoutMs: 300_000,
					worker: true,
					okCodes: [0, 1]
				});
				return { path, bytes: Number(r.stdout.split('\t')[0] ?? 0) || 0 };
			})
		)
	]);
	return { units: u, paths: p };
});

defineOp('system.poweroff', async () => {
	await exec('systemctl', ['poweroff'], { timeoutMs: 10_000 });
	return { ok: true as const };
});

defineOp('system.setTimezone', async ({ timezone }) => {
	if (!(await listTimezones()).includes(timezone))
		throw new AgentError('bad_request', `unknown timezone ${timezone}`);
	await exec('timedatectl', ['set-timezone', timezone], { timeoutMs: 10_000 });
	return { ok: true as const };
});

defineOp('system.setNtp', async ({ enabled }) => {
	await exec('timedatectl', ['set-ntp', enabled ? 'true' : 'false'], { timeoutMs: 10_000 });
	return { ok: true as const };
});

defineOp('system.setHostname', async ({ hostname }) => {
	await exec('hostnamectl', ['set-hostname', hostname], { timeoutMs: 10_000 });
	return { ok: true as const };
});
