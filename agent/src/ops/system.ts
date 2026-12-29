import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { rewriteSystemFile } from '../os/system-file.ts';
import { cleanup } from '../cancel.ts';
import { workerState } from '../worker.ts';
import { unsecuredApps } from '../app-dir.ts';
import { undoneNow } from '../undo.ts';
import os from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { hostSettings } from './host-settings.ts';
import { autoUpdates, platform } from '../os/index.ts';
import { osRelease } from '../os/release.ts';
import { mountPath } from './remote-disk-config.ts';
import { remoteDiskNames } from './remote-disk-units.ts';
import { DEFAULT_DOCKER_ROOT, dockerRoot } from './docker.ts';
import { LIMITS_LOOP, loopArmed } from '../watch-loop.ts';
import { exec, spawnCount } from '../exec.ts';
import { askDisk } from '../../../src/lib/shared/node/disk-ask.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { PROTOCOL_VERSION } from '../../../src/lib/shared/agent/protocol.ts';
import { AGENT_VERSION } from '../version.ts';
import { selfUsage } from '../../../src/lib/shared/node/self-usage.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { serverMemory } from '../os/memory.ts';
import { memoryEnds } from '../memory-watch.ts';
import { appLimitsMissing } from '../app-groups.ts';

const startedAt = Date.now();

defineOp('agent.ping', async () => {
	const [unsecured, undone] = [await unsecuredApps(), await undoneNow()];
	const ends = memoryEnds();
	return {
		version: AGENT_VERSION,
		protocol: PROTOCOL_VERSION,
		pid: process.pid,
		uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
		usage: selfUsage(),
		workers: workerState(),
		limitsWatched: loopArmed(LIMITS_LOOP),
		appLimitsMissing: appLimitsMissing(),
		spawned: spawnCount(),
		...(unsecured.length ? { unsecured } : {}),
		...(undone.length ? { undone } : {}),
		...(ends.length ? { memoryEnds: ends } : {})
	};
});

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

// os.cpus() reports an empty model, or the word "unknown", on many arm64 kernels; fall back to
// /proc/cpuinfo.
export function cpuModel(fromOs: string | undefined, cpuinfo: string): string {
	const os = fromOs?.trim();
	if (os && os.toLowerCase() !== 'unknown') return os;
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
	const release = osRelease();
	const [mem, cpuinfo] = await Promise.all([
		serverMemory(),
		readFile('/proc/cpuinfo', 'utf8').catch(() => '')
	]);
	const uptimeSec = Math.floor(os.uptime());
	const [l1, l5, l15] = os.loadavg();
	const cpus = os.cpus();
	return {
		hostname: os.hostname(),
		os: {
			id: release.ID ?? 'linux',
			name: release.NAME ?? 'Linux',
			version: release.VERSION_ID ?? ''
		},
		kernel: os.release(),
		arch: os.arch(),
		uptimeSec,
		bootTime: new Date(Date.now() - uptimeSec * 1000).toISOString(),
		loadavg: [l1 ?? 0, l5 ?? 0, l15 ?? 0],
		cpu: { model: cpuModel(cpus[0]?.model, cpuinfo), cores: cpus.length },
		memory: {
			totalBytes: mem.totalBytes,
			availableBytes: mem.availableBytes,
			swapTotalBytes: mem.swapTotalBytes,
			swapFreeBytes: mem.swapFreeBytes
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

/** The file systems worth showing; `dockerRoot` is Docker's data folder, whose mounts are containers'. */
export function parseMounts(
	text: string,
	dockerRoot = DEFAULT_DOCKER_ROOT
): { device: string; mount: string; fstype: string }[] {
	const out: { device: string; mount: string; fstype: string }[] = [];
	const seen = new Set<string>();
	for (const line of text.split('\n')) {
		const [device, rawMount, fstype] = line.split(' ');
		if (!device || !rawMount || !fstype) continue;
		if (SKIP_FSTYPES.has(fstype)) continue;
		const mount = rawMount.replace(/\\040/g, ' ');
		if (mount.startsWith('/snap/') || mount.startsWith(`${dockerRoot}/`)) continue;
		if (seen.has(mount)) continue;
		seen.add(mount);
		out.push({ device, mount, fstype });
	}
	return out;
}

defineOp('system.disks', async () => {
	// the panel's remote disks have their own list; a dead one mounted by hand is left out
	const remote = new Set((await remoteDiskNames()).map(mountPath));
	const [table, root] = await Promise.all([readFile('/proc/mounts', 'utf8'), dockerRoot()]);
	const mounts = parseMounts(table, root).filter((m) => !remote.has(m.mount));
	const disks = await Promise.all(
		mounts.map(async (m) => {
			const s = await askDisk(m.mount).catch(() => null);
			if (!s) return null;
			const total = s.blocks * s.bsize;
			return {
				...m,
				totalBytes: total,
				usedBytes: total - s.bfree * s.bsize,
				availableBytes: s.bavail * s.bsize,
				...(s.files && s.ffree !== undefined ? { inodesTotal: s.files, inodesFree: s.ffree } : {})
			};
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
	const release = osRelease();
	const [support, vendor, product, virt] = await Promise.all([
		platform().supportDates(release),
		read('/sys/class/dmi/id/sys_vendor'),
		read('/sys/class/dmi/id/product_name'),
		// exits with 1 and prints "none" on a physical machine
		exec('systemd-detect-virt', [], { timeoutMs: 10_000, okCodes: [0, 1] }).catch(() => null)
	]);
	const kind = virt?.stdout.trim() ?? '';
	return {
		os:
			release.PRETTY_NAME || `${release.NAME ?? ''} ${release.VERSION_ID ?? ''}`.trim() || 'Linux',
		...support,
		virtualization: kind && kind !== 'none' ? kind : null,
		vendor: dmiValue(vendor),
		product: dmiValue(product)
	};
}

/** What the page shows for a system without automatic patches. */
const NO_AUTO_UPDATES = {
	installed: false,
	enabled: false,
	lastRunAt: null,
	nextRunAt: null,
	time: null,
	autoReboot: false,
	rebootTime: null,
	uncovered: []
};

defineOp('system.settings', async () => {
	const [td, zones, ip, swaps, auto, rebootRequired, self, host] = await Promise.all([
		exec('timedatectl', ['show'], { timeoutMs: 10_000 }),
		listTimezones().catch(() => [] as string[]),
		exec('ip', ['-j', 'addr'], { timeoutMs: 10_000 }).catch(() => ({ stdout: '[]' })),
		readFile('/proc/swaps', 'utf8').catch(() => ''),
		platform().autoUpdates?.state() ?? NO_AUTO_UPDATES,
		platform().rebootRequired(),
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
		swap: swapOfServer(parseProcSwaps(swaps), await serverMemory()),
		autoUpdates: { ...auto, rebootRequired },
		identity: self,
		...host
	};
});

/** Inside a container /proc/swaps lists the swap of the machine below, of which this server may
 * have none. */
export function swapOfServer(
	listed: OpResult<'system.settings'>['swap'],
	own: { swapTotalBytes: number; swapFreeBytes: number }
): OpResult<'system.settings'>['swap'] {
	if (own.swapTotalBytes >= listed.totalBytes) return listed;
	return {
		totalBytes: own.swapTotalBytes,
		usedBytes: own.swapTotalBytes - own.swapFreeBytes,
		file: own.swapTotalBytes > 0 ? listed.file : null
	};
}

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
			// in use already when the failure came after `swapon` (a cancel right behind it)
			await cleanup(async () => {
				await swapOff(next).catch(() => undefined);
				await removeFile(next);
			});
			throw e;
		}
	} else if (old) {
		const free = (await serverMemory()).availableBytes;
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
			if (next)
				await cleanup(async () => {
					await swapOff(next);
					await removeFile(next);
				});
			throw e;
		}
	}
	// whole or not at all, and never from a file that could not be read
	await rewriteSystemFile(
		'/etc/fstab',
		(fstab) => fstabWithSwap(fstab, [old, next], next),
		(path) =>
			readFile(path, 'utf8').catch((e: unknown) => {
				// a server without the file has no line to lose
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
				throw e;
			})
	);
	if (old) await removeFile(old);
	return { ok: true as const, totalBytes: sizeBytes };
});

defineOp('system.setAutoUpdates', async ({ enabled }) => {
	await autoUpdates().setEnabled(enabled);
	return { ok: true as const };
});

defineOp('system.setPatchTime', async (schedule) => {
	await autoUpdates().setSchedule(schedule);
	return { ok: true as const };
});

defineOp('system.patchRuns', async () => ({
	runs: (await platform().autoUpdates?.runs()) ?? []
}));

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
		await sleep(300);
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
				// measured in part is still the better figure here; none at all stays 0, as before
				const first = (r.stdout.split('\t')[0] ?? '').trim();
				return {
					path,
					bytes: Number(first) || 0,
					...(r.code !== 0 || !/^\d+$/.test(first) ? { incomplete: true } : {})
				};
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
	// Node reads the zone once, at its start: assigning TZ makes this process read it anew
	process.env.TZ = timezone;
	return { ok: true as const };
});

defineOp('system.setNtp', async ({ enabled }) => {
	await exec('timedatectl', ['set-ntp', enabled ? 'true' : 'false'], { timeoutMs: 10_000 });
	return { ok: true as const };
});

/**
 * /etc/hosts with the server's own name in it. The line of `127.0.1.1` that names the old one
 * gets the new one in its place (its other names stay); with no such line one is added. Every
 * other line stays as it is.
 */
export function hostsWithName(text: string, old: string, name: string): string {
	const lines = text.split('\n');
	const short = (n: string) => n.split('.')[0] ?? n;
	const own = lines.findIndex((line) => {
		const [address, ...names] = (line.split('#')[0] ?? '').trim().split(/\s+/);
		return address === '127.0.1.1' && names.some((n) => short(n) === short(old));
	});
	const entry = name.includes('.') ? `127.0.1.1\t${name} ${short(name)}` : `127.0.1.1\t${name}`;
	if (own >= 0) {
		const line = lines[own] ?? '';
		const comment = line.includes('#') ? ` ${line.slice(line.indexOf('#'))}` : '';
		const others = (line.split('#')[0] ?? '')
			.trim()
			.split(/\s+/)
			.slice(1)
			.filter((n) => short(n) !== short(old) && short(n) !== short(name));
		lines[own] = [entry, ...others].join(' ') + comment;
		return lines.join('\n');
	}
	// after the lines of the loopback address, where the distributions put it
	const after = lines.findLastIndex((line) => /^127\.0\.0\.1\s/.test(line));
	lines.splice(after + 1, 0, entry);
	const out = lines.join('\n');
	return out.endsWith('\n') ? out : `${out}\n`;
}

defineOp('system.setHostname', async ({ hostname }) => {
	const old = os.hostname();
	await exec('hostnamectl', ['set-hostname', hostname], { timeoutMs: 10_000 });
	// hostnamectl leaves /etc/hosts alone: on Debian the server then could not resolve its own
	// name, and sudo and mail waited for a timeout at every call
	const resolves = await exec('getent', ['hosts', hostname], {
		timeoutMs: 10_000,
		okCodes: [0, 2]
	}).then(
		(r) => r.code === 0,
		() => true
	);
	let warning: string | undefined;
	if (!resolves)
		await cleanup(() =>
			rewriteSystemFile(
				'/etc/hosts',
				(text) => hostsWithName(text, old, hostname),
				(path) => readFile(path, 'utf8')
			)
		).catch((err: unknown) => {
			warning = `the name was set, /etc/hosts could not be updated: ${errMessage(err)}`;
		});
	return { ok: true as const, ...(warning ? { warning } : {}) };
});
