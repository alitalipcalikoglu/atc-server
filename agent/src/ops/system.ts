import os from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { PROTOCOL_VERSION } from '../../../src/lib/shared/agent/protocol.ts';
import { AGENT_VERSION } from '../version.ts';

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
	const mounts = parseMounts(await readFile('/proc/mounts', 'utf8'));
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
