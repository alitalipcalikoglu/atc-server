// What the running containers use now. The engine answers a question without its earlier reading
// (`one-shot`) with the processor time a container has used since it began, and nothing to compare it
// with: taken as it came, a container under full load that had rested for a week read "0.13 %"
// (measured 2026-12-31). So the last reading of each is kept here, and the share is what was used
// between two readings. Read from the control groups themselves; the engine, which reads the same
// files and makes a long answer of them, is asked only for a container whose group is not found.
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { containerGroups } from '../memory-watch.ts';
import { api, json, q, type RawContainer } from './docker-engine.ts';
import { defineOp } from './registry.ts';

/** Containers read at one time. */
const PARALLEL = 4;
/** Between two readings of a container that was not read before; less says little. */
const APART_MS = 1_000;
/** A reading older than this says what was used on average since then, not what is used now. */
const OLD_MS = 2 * 60_000;

type Reading = {
	/** Processor time used since the container started, in milliseconds. */
	cpuMs: number;
	/** When it was read, on a clock nobody sets. */
	at: number;
	memoryBytes: number;
};
export type Read = (id: string) => Promise<Reading | null>;

const number = (text: string, key: string): number | null => {
	const found = new RegExp(`^${key} (\\d+)`, 'm').exec(text)?.[1];
	return found === undefined ? null : Number(found);
};

/** From the files of its control group; null when it has none there, or not all of them. */
async function readGroup(dir: string): Promise<Reading | null> {
	const [cpu, current, stat] = await Promise.all(
		['cpu.stat', 'memory.current', 'memory.stat'].map((name) =>
			readFile(`${dir}/${name}`, 'utf8').catch(() => '')
		)
	);
	const used = number(cpu!, 'usage_usec');
	if (used === null || !current) return null;
	return {
		cpuMs: used / 1000,
		at: performance.now(),
		// what `docker stats` shows: without the pages of files that can be thrown away
		memoryBytes: Math.max(0, Number(current) - (number(stat!, 'inactive_file') ?? 0))
	};
}

type RawStats = {
	cpu_stats: { cpu_usage: { total_usage: number } };
	memory_stats: { usage?: number; stats?: { inactive_file?: number } };
};
async function askEngine(id: string): Promise<Reading | null> {
	try {
		const s = json<RawStats>(
			await api(
				'GET',
				`/containers/${encodeURIComponent(id)}/stats?${q({ stream: false, 'one-shot': true })}`,
				undefined,
				15_000
			)
		);
		return {
			cpuMs: s.cpu_stats.cpu_usage.total_usage / 1e6,
			at: performance.now(),
			memoryBytes: Math.max(
				0,
				(s.memory_stats.usage ?? 0) - (s.memory_stats.stats?.inactive_file ?? 0)
			)
		};
	} catch {
		return null; // it ended meanwhile
	}
}

export const readContainers = (cgroup?: string): Read => {
	const dirs = new Map(containerGroups(cgroup).map((g) => [g.id, g.dir]));
	return async (id) => {
		const dir = dirs.get(id);
		return (dir ? await readGroup(dir) : null) ?? askEngine(id);
	};
};

/** The last reading of each running container, by its whole id. */
export type Known = Map<string, Reading>;
const known: Known = new Map();

/** Whether the two tell what the container uses now, in the same life of it. */
const comparable = (before: Reading | undefined, now: Reading): before is Reading => {
	if (before === undefined || now.cpuMs < before.cpuMs) return false;
	const apart = now.at - before.at;
	return apart >= APART_MS * 0.9 && apart <= OLD_MS;
};

/** Processor (100 % is one core) and memory of the containers `ids`, which are all that run. */
export async function containerFigures(
	ids: readonly string[],
	read: Read,
	last: Known = known,
	wait: () => Promise<unknown> = () => sleep(APART_MS)
): Promise<{ id: string; cpuPct: number; memoryBytes: number }[]> {
	const readAll = async (which: readonly string[]): Promise<Known> => {
		const found = await mapLimit([...which], PARALLEL, async (id) => [id, await read(id)] as const);
		return new Map(found.flatMap(([id, r]) => (r ? [[id, r] as const] : [])));
	};
	const before = new Map(last);
	const now = await readAll(ids);
	const alone = [...now].filter(([id, r]) => !comparable(before.get(id), r)).map(([id]) => id);
	if (alone.length) {
		for (const id of alone) before.set(id, now.get(id)!);
		await wait();
		const again = await readAll(alone);
		for (const id of alone) {
			const r = again.get(id);
			if (r) now.set(id, r);
			else now.delete(id);
		}
	}
	for (const id of last.keys()) if (!now.has(id)) last.delete(id);
	return [...now].map(([id, r]) => {
		last.set(id, r);
		const b = before.get(id)!;
		const share = r.at > b.at ? Math.max(0, r.cpuMs - b.cpuMs) / (r.at - b.at) : 0;
		return { id, cpuPct: Math.round(share * 10_000) / 100, memoryBytes: r.memoryBytes };
	});
}

defineOp('docker.stats', async () => {
	const running = json<RawContainer[]>(await api('GET', '/containers/json')).map((c) => c.Id);
	const figures = await containerFigures(running, readContainers());
	return { stats: figures.map((f) => ({ ...f, id: f.id.slice(0, 12) })) };
});
