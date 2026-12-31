// Apps in several instances. They run under install/cluster-runner.mjs as one pm2 process, so that
// nothing of the app ever starts as root (the reason is in that file). This is the agent's side: how
// such a process is started, read back as what it is, and replaced without a gap.
import { fieldsOf } from './proc-stat.ts';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pm2Process } from '../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { INSTALL_DIR } from '../../src/lib/shared/paths.ts';

export const RUNNER = `${INSTALL_DIR}/cluster-runner.mjs`;
const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };

type Start = {
	script: string;
	args: string[];
	nodeArgs: string[];
	instances: number;
	execMode: 'fork' | 'cluster';
	maxMemoryRestart?: string;
};

/** `300M` as a number; a number stays what it is, and nothing is 0. */
export const bytesOf = (max: unknown): number =>
	(parseInt(String(max), 10) || 0) * (UNITS[String(max).slice(-1)] ?? 1);

/** What pm2 starts for the app: the app itself, or the runner with the app in its variables. */
export function pm2Launch(p: Start): {
	script: string;
	args: string[];
	node_args: string[];
	env: Record<string, string>;
	max_memory_restart?: string;
} {
	const { script, args, nodeArgs, maxMemoryRestart: max } = p;
	if (p.execMode === 'fork')
		return {
			script,
			args,
			node_args: nodeArgs,
			env: {},
			...(max ? { max_memory_restart: max } : {})
		};
	return {
		script: RUNNER,
		args: [script, ...args],
		node_args: [],
		env: {
			ATC_CLUSTER_INSTANCES: String(p.instances),
			ATC_CLUSTER_NODE_ARGS: JSON.stringify(nodeArgs),
			// the limit is each instance's; pm2 would only measure the runner
			...(max ? { ATC_CLUSTER_MAX_BYTES: String(bytesOf(max)) } : {})
		}
	};
}

/** How many instances the runner of this pm2 process keeps; null for any other process. */
export function runnerInstances(env: Record<string, unknown>): number | null {
	return env.pm_exec_path === RUNNER ? Math.max(1, Number(env.ATC_CLUSTER_INSTANCES) || 1) : null;
}

export async function childrenOf(pid: number): Promise<number[]> {
	const text = await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8').catch(() => '');
	return text.split(' ').filter(Boolean).map(Number);
}

/** Every process below this one, nearest first. */
export async function descendantsOf(pid: number): Promise<number[]> {
	const all: number[] = [];
	let level = [pid];
	while (level.length > 0 && all.length < 500) {
		level = (await Promise.all(level.map(childrenOf))).flat();
		all.push(...level);
	}
	return all;
}
const rssIn = (status: string): number => Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024;
/** What the processes below this one hold in memory; null when there are none. */
export async function treeMemory(pid: number): Promise<number | null> {
	const below = await descendantsOf(pid);
	if (below.length === 0) return null;
	let sum = 0;
	for (const c of below) sum += rssIn(await readFile(`/proc/${c}/status`, 'utf8').catch(() => ''));
	return sum;
}

/** Clock ticks per second of /proc/<pid>/stat: 100 on every Linux architecture we run on. */
const TICKS = 100;
let readings = new Map<number, { ticks: number; at: number }>();

/**
 * Adds what the processes below each one use: pm2 measures the one it started, which for an app in
 * instances is the runner and for `npm start` is npm.
 */
export async function withInstances(list: readonly Pm2Process[]): Promise<Pm2Process[]> {
	const next = new Map<number, { ticks: number; at: number }>();
	const out: Pm2Process[] = [];
	for (const p of list) {
		let { cpuPct, memoryBytes } = p;
		for (const pid of p.pid ? await descendantsOf(p.pid) : []) {
			const [stat, status] = await Promise.all(
				['stat', 'status'].map((f) => readFile(`/proc/${pid}/${f}`, 'utf8').catch(() => ''))
			);
			if (!stat || !status) continue;
			memoryBytes += rssIn(status);
			const f = fieldsOf(stat);
			const now = { ticks: Number(f[11]) + Number(f[12]), at: performance.now() };
			const before = readings.get(pid);
			next.set(pid, now);
			if (before && now.at > before.at)
				cpuPct += ((now.ticks - before.ticks) / TICKS / ((now.at - before.at) / 1000)) * 100;
		}
		out.push({ ...p, memoryBytes, cpuPct: Math.max(0, Math.round(cpuPct * 10) / 10) });
	}
	readings = keptReadings(readings, next, list.length > 1, performance.now());
	return out;
}
/** A reading older than this is of a process that ended, or of an app nobody looks at any more. */
const READING_KEPT_MS = 10 * 60_000;
/**
 * The readings the next look compares with. A whole list replaces them; a list of one app must not
 * drop those of the others, so it is added to them. On a server with one app every list is such a
 * list: the readings of processes that had ended were kept for ever, one for each short-lived child
 * the app ever started. What was not read again for ten minutes goes.
 */
export function keptReadings<R extends { at: number }>(
	old: ReadonlyMap<number, R>,
	next: ReadonlyMap<number, R>,
	whole: boolean,
	now: number
): Map<number, R> {
	if (whole) return new Map(next);
	const kept = new Map([...old].filter(([, r]) => now - r.at < READING_KEPT_MS));
	for (const [pid, r] of next) kept.set(pid, r);
	return kept;
}

/** Replaces the instances one by one; ends when none of the old ones is left. */
export async function reloadInstances(pid: number, timeoutMs = 110_000): Promise<void> {
	const old = await childrenOf(pid);
	process.kill(pid, 'SIGHUP');
	const end = Date.now() + timeoutMs;
	let left = old.length;
	// longer than an instance may take to become ready
	let patience = Date.now() + 25_000;
	while (left > 0) {
		await sleep(250);
		const now = new Set(await childrenOf(pid));
		if (now.size === 0) throw new AgentError('exec_failed', 'the app ended during the reload');
		const still = old.filter((c) => now.has(c)).length;
		if (still < left) patience = Date.now() + 45_000;
		left = still;
		if (left > 0 && (Date.now() > patience || Date.now() > end))
			throw new AgentError('exec_failed', 'the new instances did not start; the old ones go on');
	}
}
