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
let failures = 0;
/** Whether the system refuses the groups that hold the limits of the apps (agent.ping). */
export const appsUnlimited = (): boolean => failures >= REFUSED;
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
			now++;
		}
		moved += now;
		if (now === 0) break;
	}
	// only a group without processes of its own may hand the processor on to those below it
	const names: string[] = await readdir(group).catch(() => []);
	if (!names.includes(DAEMON)) return moved;
	const given = (await text(`${group}/cgroup.subtree_control`)).trim().split(/\s+/);
	if (!given.includes('cpu') || !given.includes('pids')) {
		await writeFile(`${group}/cgroup.subtree_control`, '+cpu +pids');
		// those made before the group could be given a limit
		for (const name of names) if (name.startsWith('app-')) await cap(`${group}/${name}`);
	}
	// by itself: a server whose kernel does not count memory keeps the other two
	if (!given.includes('memory') && /\bmemory\b/.test(await text(`${group}/cgroup.controllers`)))
		await writeFile(`${group}/cgroup.subtree_control`, '+memory');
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

/**
 * Looks every ten seconds. Not at all where systemd was not told to leave the groups below the
 * unit alone. While the system refuses them (a container without the controller, a control group
 * that was mounted read-only) it looks every five minutes, and the panel tells the administrator.
 * `hold` writes the memory limits (ops/pm2.ts: they are those pm2 was given).
 */
export async function watchApps(
	hold: () => Promise<unknown>,
	place: () => Promise<number> = placeApps
): Promise<void> {
	const { stdout } = await exec('systemctl', ['show', UNIT, '-p', 'Delegate', '--value'], {
		timeoutMs: 15_000
	});
	if (stdout.trim() !== 'yes') return;
	let busy = false;
	/** The groups have their limits: written at the first look, and when something was started. */
	let held = false;
	const look = async (): Promise<void> => {
		if (busy) return;
		busy = true;
		try {
			if ((await place()) > 0) held = false;
			if (!held) {
				await hold();
				held = true;
			}
			await noteKills(APPS_GROUP);
			if (failures >= REFUSED) log.info('the apps have groups of their own again');
			failures = 0;
		} catch (err) {
			// what was written before it failed may not have been all
			held = false;
			// pm2 may have been stopped in the middle of a look
			if (++failures === REFUSED)
				log.warn({ err }, 'the apps share the processor without groups of their own');
		} finally {
			busy = false;
			setTimeout(() => void look(), failures < REFUSED ? EVERY_MS : REFUSED_MS).unref();
		}
	};
	await look();
}
