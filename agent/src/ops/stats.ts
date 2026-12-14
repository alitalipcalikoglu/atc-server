// Live resource stats: CPU from /proc/stat deltas, memory from /proc/meminfo, network from /proc/net/dev,
// disk I/O from /proc/diskstats. The first call after start has no delta and reports zero rates.
import os from 'node:os';
import { readFile, readdir } from 'node:fs/promises';
import { defineOp } from './registry.ts';

type CpuTimes = { idle: number; total: number };
type Snapshot = {
	at: number;
	cpus: CpuTimes[];
	net: Map<string, { rx: number; tx: number }>;
	disk: { read: number; write: number };
};

let previous: Snapshot | null = null;

export function parseProcStat(text: string): CpuTimes[] {
	const out: CpuTimes[] = [];
	for (const line of text.split('\n')) {
		if (!/^cpu\d+ /.test(line)) continue;
		const f = line.trim().split(/\s+/).slice(1).map(Number);
		const idle = (f[3] ?? 0) + (f[4] ?? 0); // idle + iowait
		const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
		out.push({ idle, total });
	}
	return out;
}

export function parseNetDev(text: string): Map<string, { rx: number; tx: number }> {
	const out = new Map<string, { rx: number; tx: number }>();
	for (const line of text.split('\n').slice(2)) {
		const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
		if (!m) continue;
		const iface = m[1]!;
		if (
			iface === 'lo' ||
			iface.startsWith('veth') ||
			iface.startsWith('br-') ||
			iface === 'docker0'
		)
			continue;
		const f = m[2]!.trim().split(/\s+/).map(Number);
		out.set(iface, { rx: f[0] ?? 0, tx: f[8] ?? 0 });
	}
	return out;
}

// Whole devices only (sda, nvme0n1, vda, mmcblk0), not partitions, loops or dm.
export function parseDiskstats(text: string): { read: number; write: number } {
	let read = 0;
	let write = 0;
	for (const line of text.split('\n')) {
		const f = line.trim().split(/\s+/);
		const name = f[2];
		if (!name) continue;
		if (!/^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(name)) continue;
		read += Number(f[5] ?? 0) * 512;
		write += Number(f[9] ?? 0) * 512;
	}
	return { read, write };
}

function parseMeminfo(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of text.split('\n')) {
		const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
		if (m) out[m[1]!] = Number(m[2]) * 1024;
	}
	return out;
}

async function countProcesses(): Promise<number> {
	const names = await readdir('/proc').catch(() => [] as string[]);
	return names.filter((n) => /^\d+$/.test(n)).length;
}

export function cpuUsage(
	prev: CpuTimes[] | undefined,
	cur: CpuTimes[]
): { usagePct: number; cores: number[] } {
	const cores = cur.map((c, i) => {
		const p = prev?.[i];
		if (!p) return 0;
		const total = c.total - p.total;
		const idle = c.idle - p.idle;
		return total > 0 ? Math.max(0, Math.min(100, ((total - idle) / total) * 100)) : 0;
	});
	const usagePct = cores.length ? cores.reduce((a, b) => a + b, 0) / cores.length : 0;
	const r = (n: number) => Math.round(n * 10) / 10;
	return { usagePct: r(usagePct), cores: cores.map(r) };
}

defineOp('system.stats', async () => {
	const [stat, meminfo, netdev, diskstats, processes] = await Promise.all([
		readFile('/proc/stat', 'utf8'),
		readFile('/proc/meminfo', 'utf8'),
		readFile('/proc/net/dev', 'utf8'),
		readFile('/proc/diskstats', 'utf8').catch(() => ''),
		countProcesses()
	]);
	const now: Snapshot = {
		at: Date.now(),
		cpus: parseProcStat(stat),
		net: parseNetDev(netdev),
		disk: parseDiskstats(diskstats)
	};
	const prev = previous;
	previous = now;
	const dt = prev ? Math.max(0.001, (now.at - prev.at) / 1000) : 0;
	const rate = (a: number, b: number) => (dt > 0 ? Math.max(0, Math.round((a - b) / dt)) : 0);
	const mem = parseMeminfo(meminfo);
	const total = mem.MemTotal ?? os.totalmem();
	const avail = mem.MemAvailable ?? os.freemem();
	const swapTotal = mem.SwapTotal ?? 0;
	const [l1, l5, l15] = os.loadavg();
	return {
		at: new Date(now.at).toISOString(),
		cpu: cpuUsage(prev?.cpus, now.cpus),
		memory: {
			totalBytes: total,
			usedBytes: total - avail,
			availableBytes: avail,
			swapTotalBytes: swapTotal,
			swapUsedBytes: swapTotal - (mem.SwapFree ?? 0)
		},
		loadavg: [l1 ?? 0, l5 ?? 0, l15 ?? 0],
		net: [...now.net].map(([iface, c]) => {
			const p = prev?.net.get(iface);
			return {
				iface,
				rxBytes: c.rx,
				txBytes: c.tx,
				rxBytesPerSec: p ? rate(c.rx, p.rx) : 0,
				txBytesPerSec: p ? rate(c.tx, p.tx) : 0
			};
		}),
		diskIo: {
			readBytesPerSec: prev ? rate(now.disk.read, prev.disk.read) : 0,
			writeBytesPerSec: prev ? rate(now.disk.write, prev.disk.write) : 0
		},
		uptimeSec: Math.floor(os.uptime()),
		processes
	};
});
