// The most memory each hosted app may take. pm2 and the agent look at an app every half minute and
// start it anew past its limit: one that grew faster took the memory of all others meanwhile, and of
// an app on PHP pm2 sees the script alone. The kernel holds the group of the account to a number
// (agent/src/app-groups.ts); the restart comes first, as that number lies above the limit.
import { youngerThan } from '../../src/lib/shared/age.ts';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { bytesOf, runnerInstances } from './cluster.ts';
import { log } from './log.ts';
import { noteEnd, readMemory, type MemoryEnd } from './memory-watch.ts';

const MB = 1024 ** 2;
/** Of the memory of the server, for all of an app whose owner set no limit. */
export const SHARE = 0.8;
/** Room over a limit: an app may touch it for a moment, and the kernel counts more than a process does. */
const over = (limit: number): number => Math.max(limit * 1.5, limit + 64 * MB);

export type Held = { name?: string; pm2_env?: Record<string, unknown> };

const phpNumber = (args: readonly unknown[], key: string): number =>
	Number(args.map((a) => new RegExp(`^${key}=(\\d+)$`).exec(String(a))?.[1]).find(Boolean) ?? 0);

/** What one pm2 process and all below it may take; null: nobody set a limit. */
export function mostOf(env: Record<string, unknown>): number | null {
	// pm2 keeps the number; what is about to be started still has the word (300M)
	const set = bytesOf(env.max_memory_restart);
	if (set > 0) return over(set);
	const instances = runnerInstances(env);
	const each = Number(env.ATC_CLUSTER_MAX_BYTES);
	// a reload starts the new instance before the old one goes
	if (instances !== null && each > 0) return over(each) * (instances + 1);
	const args = Array.isArray(env.args) ? (env.args as unknown[]) : [];
	if (!/\/php-server\.sh$/.test(String(args[0]))) return null;
	const all = phpNumber(args, 'memory') * phpNumber(args, 'children') * MB;
	// the web server in front, the cache of compiled code and the main process
	return all > 0 ? all + 256 * MB : null;
}

export type Most = { bytes: number; name: string };
/**
 * By account. Two versions of an app stand side by side while one takes over from the other: each
 * is a process of pm2, and what they may take adds up.
 */
export function mostByAccount(list: readonly Held[], serverBytes: number): Map<number, Most> {
	const share = Math.floor(serverBytes * SHARE);
	const out = new Map<number, Most>();
	for (const { name = '', pm2_env: env = {} } of list) {
		const uid = Number(env.uid);
		if (!Number.isInteger(uid) || uid <= 0) continue;
		const before = out.get(uid);
		const bytes = Math.min(share, Math.floor((before?.bytes ?? 0) + (mostOf(env) ?? share)));
		out.set(uid, { bytes, name: before?.name ?? name });
	}
	return out;
}

const text = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '');
/** A group that is gone, or one without the controller, has no such file. */
const put = (path: string, value: string): Promise<void> =>
	writeFile(path, value, { flag: 'r+' }).catch((e: unknown) => {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
	});

/** Which app each group is, for the message when the kernel ends something in it. */
const names = new Map<string, Most>();

/** Writes the numbers to the groups; one of an account pm2 does not know stays as it is. */
export async function holdMemory(
	list: readonly Held[],
	group: string,
	serverBytes = readMemory().totalBytes
): Promise<void> {
	if (serverBytes <= 0) return;
	for (const [uid, most] of mostByAccount(list, serverBytes)) {
		const name = `app-${uid}`;
		names.set(name, most);
		await put(`${group}/${name}/memory.max`, String(most.bytes));
		// not a second time as much on the disk
		await put(`${group}/${name}/memory.swap.max`, String(Math.floor(most.bytes / 2)));
	}
}

/** How often each group lost a process, at the last look. */
const lost = new Map<string, number>();
const toldAt = new Map<string, number>();
/** An app that runs into its limit again and again is told of once in this time. */
const AGAIN_MS = 10 * 60_000;

/** Notes the apps the kernel ended a process of; the panel tells them on (notify/memory-ends.ts). */
export async function noteKills(
	group: string,
	note: (e: MemoryEnd) => void = noteEnd,
	now = Date.now()
): Promise<void> {
	const there = (await readdir(group).catch(() => [])).filter((n) => n.startsWith('app-'));
	for (const name of lost.keys()) if (!there.includes(name)) lost.delete(name);
	for (const name of there) {
		const kills = /^oom_kill (\d+)/m.exec(await text(`${group}/${name}/memory.events`))?.[1];
		if (kills === undefined) continue;
		const before = lost.get(name);
		lost.set(name, Number(kills));
		// the first look after a start of the agent cannot tell when it was
		if (before === undefined || Number(kills) <= before) continue;
		const most = names.get(name);
		if (!most || youngerThan(toldAt.get(most.name) ?? -Infinity, AGAIN_MS, now)) continue;
		toldAt.set(most.name, now);
		log.warn({ app: most.name, bytes: most.bytes }, 'an app ran into its memory, a process ended');
		note({
			at: new Date(now).toISOString(),
			kind: 'app',
			name: most.name,
			bytes: most.bytes,
			freeBytes: 0,
			stopped: false,
			ownLimit: true
		});
	}
}
