// The workers of an agent that is gone: how they are known, and how they are ended before new work
// begins.
import { startOf } from './proc-stat.ts';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { isActive } from './os/units.ts';
import { WORKER_MARK, WORKER_SLICE } from './worker.ts';
import { createHash } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const CGROUPS = '/sys/fs/cgroup';

/**
 * The workers in the slice that still have a process: the scopes `systemd-run` made for them. What
 * else runs there is not a worker and is left alone: until 1.62.5 the scheduled tasks were services
 * of this slice, and one that was running when the panel was updated is still in it. Null where the
 * control groups cannot be read this way (no cgroup v2): systemd is asked about the slice instead.
 */
export async function workerScopes(root = CGROUPS): Promise<string[] | null> {
	const slice = `${root}/system.slice/${WORKER_SLICE}`;
	let names: string[];
	try {
		names = await readdir(slice);
	} catch (err) {
		const unified = await access(`${root}/cgroup.controllers`).then(
			() => true,
			() => false
		);
		// no such slice: nothing in it
		return unified && (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
	}
	const alive: string[] = [];
	for (const name of names) {
		if (!/^[A-Za-z0-9@_.:\\-]+\.scope$/.test(name)) continue;
		const events = await readFile(`${slice}/${name}/cgroup.events`, 'utf8').catch(() => '');
		if (/^populated 1$/m.test(events)) alive.push(name);
	}
	return alive;
}

/** Whether a worker of the slice still lives, whatever systemd thinks of its unit. */
export async function workersAlive(root = CGROUPS): Promise<boolean> {
	const scopes = await workerScopes(root);
	if (scopes !== null) return scopes.length > 0;
	const events = `${root}/system.slice/${WORKER_SLICE}/cgroup.events`;
	try {
		return /^populated 1$/m.test(await readFile(events, 'utf8'));
	} catch (err) {
		const unified = await access(`${root}/cgroup.controllers`).then(
			() => true,
			() => false
		);
		// no such slice: nothing in it. Any other answer, or no cgroup v2 here: systemd is asked
		if (unified && (err as NodeJS.ErrnoException).code === 'ENOENT') return false;
		return isActive(WORKER_SLICE);
	}
}

/** Where 1.59.0 kept a random mark. */
const MARK_FILE = '/run/atc-server/worker-mark';

/**
 * The mark of this server's workers since its last start: worked out, not kept, so there is nothing
 * to lose. Before: a mark that could not be written down was gone with the agent, and the next one did
 * not know the workers. It is no secret and needs none: only together with the agent's own control
 * group does it make a process a worker, and only root puts one there.
 */
export async function workerMark(proc = '/proc', machine = '/etc/machine-id'): Promise<string> {
	const id = (file: string) => readFile(file, 'utf8').catch(() => '');
	const [boot, host] = await Promise.all([id(`${proc}/sys/kernel/random/boot_id`), id(machine)]);
	return createHash('sha256').update(`atc worker\n${host.trim()}\n${boot.trim()}`).digest('hex');
}

/**
 * Every mark a worker of an earlier agent may carry: today's, the kept one of 1.59.0 and the fixed
 * one of 1.57.0 and 1.58.0. An update restarts the agent, and its workers live on.
 */
export async function knownMarks(file = MARK_FILE): Promise<string[]> {
	const kept = (await readFile(file, 'utf8').catch(() => '')).trim();
	return [await workerMark(), ...(/^[0-9a-f]{64}$/.test(kept) ? [kept] : []), '1'];
}

/** One process, not only its number: another one may get the number once it is gone. */
export type Stray = { pid: number; started: string };

type ProcOptions = { marks: readonly string[]; proc?: string; self?: number };

/** The control group systemd put a process in (its own line: version 2, or version 1's by name). */
const groupOf = async (proc: string, pid: number | string): Promise<string | null> =>
	/^(?:0::|\d+:name=systemd:)(.+)$/m.exec(
		await readFile(`${proc}/${pid}/cgroup`, 'utf8').catch(() => '')
	)?.[1] ?? null;

async function strayAt(
	pid: number,
	group: string,
	{ marks, proc = '/proc' }: ProcOptions
): Promise<Stray | null> {
	const started = await startOf(pid, proc);
	if (!started || (await groupOf(proc, pid)) !== group) return null;
	const env = await readFile(`${proc}/${pid}/environ`, 'utf8').catch(() => '');
	const mark = env.split('\0').find((v) => v.startsWith(`${WORKER_MARK}=`));
	if (!mark || !marks.includes(mark.slice(WORKER_MARK.length + 1))) return null;
	// the same one from the first look to the last
	return (await startOf(pid, proc)) === started ? { pid, started } : null;
}

/**
 * Workers that ran without systemd-run. Two things make a process one: it is in the control group of
 * the agent's own service, where systemd leaves what the last agent started and nobody else can put
 * anything, and it carries a worker's mark, which a shell opened in the panel does not. Before: a
 * mark alone could have been anybody's.
 */
export async function strayWorkers(o: ProcOptions): Promise<Stray[]> {
	const { proc = '/proc', self = process.pid } = o;
	const group = await groupOf(proc, self);
	if (!group) return [];
	const found: Stray[] = [];
	for (const name of await readdir(proc)) {
		if (!/^\d+$/.test(name) || Number(name) === self) continue;
		const stray = await strayAt(Number(name), group, o);
		if (stray) found.push(stray);
	}
	return found;
}

/** Each is looked at again right before its signal: its number may belong to another by now. */
export async function signalStrays(
	strays: readonly Stray[],
	signal: NodeJS.Signals,
	o: ProcOptions,
	send: (pid: number, signal: NodeJS.Signals) => void = (pid, s) => void process.kill(pid, s)
): Promise<void> {
	const group = await groupOf(o.proc ?? '/proc', o.self ?? process.pid);
	for (const { pid, started } of group ? strays : []) {
		if ((await strayAt(pid, group!, o))?.started !== started) continue;
		try {
			send(pid, signal);
		} catch {
			/* gone */
		}
	}
}

/**
 * What of the slice is ended: the scopes of the workers, never the slice with all that is in it.
 * The whole slice only where its scopes cannot be listed.
 */
export const leftoverUnits = async (root = CGROUPS): Promise<string[]> =>
	(await workerScopes(root)) ?? [WORKER_SLICE];

type LeftoverSteps = {
	stop: () => Promise<unknown>;
	kill: () => Promise<unknown>;
	alive: () => Promise<boolean>;
	pause: (ms?: number) => Promise<unknown>;
};

export function leftoverSteps(marks: readonly string[]): LeftoverSteps {
	const strays = () => strayWorkers({ marks });
	const signal = async (s: NodeJS.Signals) => signalStrays(await strays(), s, { marks });
	return {
		stop: async () => {
			await signal('SIGTERM');
			const units = await leftoverUnits();
			return units.length > 0 && exec('systemctl', ['stop', ...units], { timeoutMs: 45_000 });
		},
		kill: async () => {
			await signal('SIGKILL');
			const units = await leftoverUnits();
			return units.length > 0 && exec('systemctl', ['kill', '--signal=SIGKILL', ...units]);
		},
		alive: async () => (await strays()).length > 0 || (await workersAlive()),
		pause: (ms = 1000) => delay(ms, undefined, { ref: false })
	};
}

/**
 * Ends the workers of an agent that is gone: nobody reads what they say, and the new agent's locks
 * know nothing of them. Resolves when none is left. Before: a stop that failed or took too long was
 * only logged, and new work began beside the old. One stuck in the kernel (a dead network disk)
 * cannot be killed; it is waited for as long as it takes.
 */
export async function endLeftovers(steps: LeftoverSteps): Promise<void> {
	for (let round = 0; ; round++) {
		// asked to end in the first rounds only: what did not listen then is killed, not asked again
		if (round < ASKING_ROUNDS)
			await steps.stop().catch((err: unknown) => {
				if (round === 0) log.warn({ err }, 'could not stop the workers of the previous agent');
			});
		// no answer is not "none left"; what was just asked to end gets a moment (restic takes its
		// lock away)
		const looks = round < ASKING_ROUNDS ? 5 : 1;
		for (let look = 0; look < looks; look++) {
			if (!(await steps.alive().catch(() => true))) return;
			if (look < looks - 1) await steps.pause();
		}
		if (round === 0) log.warn('workers of the previous agent still run; heavy work waits');
		await steps.kill().catch(() => undefined);
		await steps.pause(leftoverWait(round));
	}
}

/** Rounds in which the workers of the previous agent are asked to end before they are killed. */
const ASKING_ROUNDS = 3;

/**
 * The wait after a round: 1 s, doubled up to a minute. One that cannot be killed was looked for
 * every few seconds for as long as it lived, with a walk over /proc each time.
 */
export const leftoverWait = (round: number): number => Math.min(1000 * 2 ** round, 60_000);
