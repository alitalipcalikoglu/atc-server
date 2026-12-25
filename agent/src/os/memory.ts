// How much memory this server really has. `/proc/meminfo` of a container is that of the machine it
// lies on: a server limited to 8 GB on a machine of 16 GB passed for 63 % full while it stood at its
// limit, nothing warned, and an update of the panel made it stop answering. The limit is in the
// control group; a server without one (no `memory.max` at the root) is what meminfo says.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';

export type ServerMemory = {
	totalBytes: number;
	availableBytes: number;
	swapTotalBytes: number;
	swapFreeBytes: number;
	/** The control group holds it below what the machine has. */
	limited: boolean;
};

export function parseMeminfo(text: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const line of text.split('\n')) {
		const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
		if (m) out[m[1]!] = Number(m[2]) * 1024;
	}
	return out;
}

const CGROUP = '/sys/fs/cgroup';
/** A number of bytes; null for "max" and for a file that is not there. */
const bytes = (text: string): number | null => (/^\d+\s*$/.test(text) ? Number(text) : null);

export type MemoryFiles = {
	meminfo: string;
	max: string;
	current: string;
	stat: string;
	swapMax: string;
	swapCurrent: string;
};
export function memoryOf(f: MemoryFiles): ServerMemory {
	const mem = parseMeminfo(f.meminfo);
	const total = mem.MemTotal ?? os.totalmem();
	const available = mem.MemAvailable ?? os.freemem();
	let swapTotal = mem.SwapTotal ?? 0;
	let swapFree = mem.SwapFree ?? 0;
	const swapMax = bytes(f.swapMax);
	if (swapMax !== null && swapMax < swapTotal) {
		swapTotal = swapMax;
		swapFree = Math.min(swapFree, Math.max(0, swapMax - (bytes(f.swapCurrent) ?? 0)));
	}
	const max = bytes(f.max);
	const current = bytes(f.current);
	const swap = { swapTotalBytes: swapTotal, swapFreeBytes: swapFree };
	if (max === null || current === null || max >= total)
		return { totalBytes: total, availableBytes: available, ...swap, limited: false };
	// the page cache counts as used there, and is given back when somebody needs it
	const part = (key: string) => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(f.stat)?.[1] ?? 0);
	const cache = part('active_file') + part('inactive_file') + part('slab_reclaimable');
	const free = Math.min(max, Math.max(0, max - Math.max(0, current - cache)));
	return { totalBytes: max, availableBytes: Math.min(free, available), ...swap, limited: true };
}

export async function serverMemory(cgroup = CGROUP): Promise<ServerMemory> {
	const read = (path: string) => readFile(path, 'utf8').catch(() => '');
	const [meminfo, max, current, stat, swapMax, swapCurrent] = await Promise.all([
		read('/proc/meminfo'),
		...['max', 'current', 'stat', 'swap.max', 'swap.current'].map((n) =>
			read(`${cgroup}/memory.${n}`)
		)
	]);
	return memoryOf({
		meminfo: meminfo ?? '',
		max: max!,
		current: current!,
		stat: stat!,
		swapMax: swapMax!,
		swapCurrent: swapCurrent!
	});
}

/** The memory of this server, its limit included. */
export function totalMemory(cgroup = CGROUP): number {
	let max: number | null = null;
	try {
		max = bytes(readFileSync(`${cgroup}/memory.max`, 'utf8'));
	} catch {
		// no limit here
	}
	return Math.min(os.totalmem(), max ?? Infinity);
}
