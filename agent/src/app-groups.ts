// Every hosted app has a share of the processor and of the process table of its own. All of them run
// below one pm2 in one control group: an app that kept starting processes used up what the unit was
// allowed, and the others could start none; one with a hundred busy threads had a hundred shares.
//
// How many processes an account may have is a limit of the unit (LimitNPROC in pm2-root.service),
// which every app has from its first instruction on. The share of the processor needs a group for
// each account below the unit's (Delegate=). A process can only be moved there once it runs: its
// children then start in the same group, and what pm2 starts anew is moved at the next look.
// The group holds the number of processes as well: an app started by a pm2 from before the limit
// has none of its own, and what it says about itself is not asked. How much memory it may take is
// in app-memory.ts.
import { showUnit } from './os/units.ts';
import { mkdir, readdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { noteKills } from './app-memory.ts';
import { exec } from './exec.ts';
import { log } from './log.ts';

const UNIT = 'pm2-root.service';
export const APPS_GROUP = `/sys/fs/cgroup/system.slice/${UNIT}`;
/** pm2 itself, and whatever it just started. */
const DAEMON = 'daemon';
const EVERY_MS = 10_000;
/** So many looks in a row that failed are no accident. */
const REFUSED = 5;
const REFUSED_MS = 5 * 60_000;
/** A written limit does not go by itself: it is read back this often, for one changed from outside. */
const CHECK_MS = 5 * 60_000;
let failures = 0;
let lacking: AppLimit[] = [];
/** The limits the apps run without, as far as that is no passing thing (agent.ping). */
export const appLimitsMissing = (): AppLimit[] => lacking;
/** As in install/pm2-root.service, for a pm2 that was started before that file had it. */
export const APP_PROCESSES = 2048;

const text = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '');
const pidsIn = async (group: string): Promise<string[]> =>
	(await text(`${group}/cgroup.procs`)).split('\n').filter(Boolean);
/** The account a process runs under; null when it is gone. */
const uidOf = async (pid: string, proc: string): Promise<number | null> => {
	const uid = /^Uid:\s+(\d+)/m.exec(await text(`${proc}/${pid}/status`))?.[1];
	return uid === undefined ? null : Number(uid);
};

/** Whether either of the two limits (soft, hard) is above ours: "infinity" reads as a number too. */
const tooMany = (limits: string): boolean =>
	(/^Max processes\s+(\S+)\s+(\S+)/m.exec(limits) ?? [])
		.slice(1)
		.some((v) => v === 'unlimited' || Number(v) > APP_PROCESSES);

/** For pm2 itself, so for all it starts from then on; root is not held to it. */
const limitProcesses = (pid: string): Promise<unknown> =>
	exec('prlimit', ['--pid', pid, `--nproc=${APP_PROCESSES}:${APP_PROCESSES}`], {
		timeoutMs: 10_000
	});

type Deps = {
	group?: string;
	proc?: string;
	limit?: (pid: string) => Promise<unknown>;
};

/**
 * A process was moved, or the groups were given a controller, since the watch looked: whoever did it.
 * The panel moves what it starts as well (ops/pm2.ts), and the watch found nothing to move then.
 */
let regrouped = false;

/**
 * Puts each process that is not in the group of its account yet there; how many were moved. When
 * nothing was started since the last look this reads a few small files.
 */
export async function placeApps({
	group = APPS_GROUP,
	proc = '/proc',
	limit = limitProcesses
}: Deps = {}): Promise<number> {
	let moved = 0;
	// a process that starts others while it is moved leaves some behind: they are there next time
	for (let round = 0; round < 3; round++) {
		const loose = await pidsIn(group);
		const fresh = [...loose, ...(await pidsIn(`${group}/${DAEMON}`))];
		let now = 0;
		for (const pid of fresh) {
			const uid = await uidOf(pid, proc);
			if (uid === null || (uid === 0 && !loose.includes(pid))) continue;
			const name = uid === 0 ? DAEMON : `app-${uid}`;
			if (uid === 0 && tooMany(await text(`${proc}/${pid}/limits`)))
				await limit(pid).catch((err: unknown) =>
					log.warn(
						{ err, pid },
						'pm2 starts apps without a limit of processes until they are moved'
					)
				);
			await mkdir(`${group}/${name}`, { recursive: true });
			if (uid !== 0) await cap(`${group}/${name}`);
			try {
				await writeFile(`${group}/${name}/cgroup.procs`, pid);
			} catch (e) {
				// it ended meanwhile
				if ((e as NodeJS.ErrnoException).code === 'ESRCH') continue;
				throw e;
			}
			regrouped = true;
			now++;
		}
		moved += now;
		if (now === 0) break;
	}
	// only a group without processes of its own may hand the processor on to those below it
	const names: string[] = await readdir(group).catch(() => []);
	if (!names.includes(DAEMON)) return moved;
	const given = (await text(`${group}/cgroup.subtree_control`)).trim().split(/\s+/);
	// what the kernel of this server has: one that does not count memory keeps the other two
	const has = (await text(`${group}/cgroup.controllers`)).trim().split(/\s+/);
	const next = ALL.filter((c) => has.includes(c) && !given.includes(c));
	if (next.length) {
		await writeFile(`${group}/cgroup.subtree_control`, next.map((c) => `+${c}`).join(' '));
		regrouped = true;
		// those made before the group could be given a limit
		for (const name of names) if (name.startsWith('app-')) await cap(`${group}/${name}`);
	}
	if (moved > 0) await dropEmpty(group);
	return moved;
}

/** Limits the group itself; there is nothing to write to until the unit hands `pids` on. */
async function cap(dir: string): Promise<void> {
	await writeFile(`${dir}/pids.max`, String(APP_PROCESSES), { flag: 'r+' }).catch((e: unknown) => {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
	});
}

/** The groups of apps that are gone; one that still holds a process refuses to go. */
async function dropEmpty(group: string): Promise<void> {
	for (const name of await readdir(group).catch(() => []))
		if (name.startsWith('app-')) await rmdir(`${group}/${name}`).catch(() => undefined);
}

/** The limits an app is held to, each by a controller of the kernel of its own. */
const LIMITS = { cpu: 'cpu.weight', memory: 'memory.max', pids: 'pids.max' } as const;
export type AppLimit = keyof typeof LIMITS;
const ALL = Object.keys(LIMITS) as AppLimit[];

/**
 * Which limits the groups of the apps do not have, read back from the kernel: a controller it does
 * not have, or that the unit was not handed, takes the file with it, and writing to it said nothing.
 * Empty while no app runs.
 */
export async function missingLimits(group = APPS_GROUP): Promise<AppLimit[]> {
	const missing = new Set<AppLimit>();
	for (const name of await readdir(group).catch(() => [] as string[])) {
		if (!name.startsWith('app-') || !(await pidsIn(`${group}/${name}`)).length) continue;
		for (const limit of ALL) {
			const value = (await text(`${group}/${name}/${LIMITS[limit]}`)).trim();
			// it may have ended since: a group that is gone is no group without limits
			if ((value === '' || value === 'max') && (await pidsIn(`${group}/${name}`)).length)
				missing.add(limit);
		}
	}
	return ALL.filter((l) => missing.has(l));
}

/** Whether anything but pm2 itself runs in the group of the unit, or right below it. */
async function appsRun(group: string, proc: string): Promise<boolean> {
	for (const pid of await pidsIn(group)) if ((await uidOf(pid, proc)) !== 0) return true;
	return false;
}

const delegatedNow = async (): Promise<boolean> =>
	(await showUnit(UNIT, 'Delegate')).Delegate === 'yes';

type Watch = {
	place?: () => Promise<number>;
	delegated?: () => Promise<boolean>;
	group?: string;
	proc?: string;
};

/**
 * Looks every ten seconds. While the system refuses the groups (a container without the controller, a
 * control group that was mounted read-only, a unit systemd was not told to leave alone) it looks
 * every five minutes, and the panel tells the administrator, as it does of a single limit the
 * kernel does not hold. `hold` writes the memory limits (ops/pm2.ts: they are those pm2 was given).
 */
export async function watchApps(
	hold: () => Promise<unknown>,
	{ place = placeApps, delegated = delegatedNow, group = APPS_GROUP, proc = '/proc' }: Watch = {}
): Promise<void> {
	let ours = false;
	/** The groups have their limits: written at the first look, and when something was started. */
	let held = false;
	let heldAt = 0;
	/** Looks in a row that found a limit missing. */
	let short = 0;
	let checkedAt = 0;
	/** What the unit is not allowed to do itself; true when there is nothing more to do for now. */
	const notOurs = async (): Promise<boolean> => {
		if (ours) return false;
		// pm2 does not run, or never did
		if (!(await readdir(group).catch(() => null))) return true;
		ours = await delegated();
		if (ours) return false;
		const running = await appsRun(group, proc);
		if (running && !lacking.length)
			log.warn('systemd keeps the groups of the apps to itself (Delegate=): they have no limits');
		lacking = running ? ALL : [];
		failures = running ? REFUSED : 0;
		return true;
	};
	/** A look that came to its end. */
	const settled = (missing: AppLimit[]): void => {
		if (failures >= REFUSED) log.info('the apps have groups of their own again');
		failures = 0;
		lacking = missing;
	};
	const look = async (): Promise<void> => {
		if (await notOurs()) return;
		if ((await place()) > 0 || regrouped) held = false;
		regrouped = false;
		const wrote = !held;
		if (!held || (short >= REFUSED && Date.now() - heldAt > REFUSED_MS)) {
			await hold();
			held = true;
			heldAt = Date.now();
		}
		await noteKills(group);
		// three files of every app
		if (!wrote && short === 0 && Date.now() - checkedAt < CHECK_MS) return settled([]);
		const missing = await missingLimits(group);
		checkedAt = Date.now();
		short = missing.length ? short + 1 : 0;
		// written once more; an app that is just being started has none for a moment
		if (missing.length && short < REFUSED) held = false;
		if (short === REFUSED)
			log.warn({ missing }, 'the kernel does not hold every limit of the apps');
		settled(short >= REFUSED ? missing : []);
	};
	const turn = async (): Promise<void> => {
		try {
			await look();
		} catch (err) {
			// what was written before it failed may not have been all
			held = false;
			// pm2 may have been stopped in the middle of a look
			if (++failures === REFUSED)
				log.warn({ err }, 'the apps share the processor without groups of their own');
			if (failures >= REFUSED) lacking = ALL;
		}
		setTimeout(() => void turn(), failures < REFUSED ? EVERY_MS : REFUSED_MS).unref();
	};
	await turn();
}
