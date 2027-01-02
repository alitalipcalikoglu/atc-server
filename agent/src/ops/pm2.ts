// What the panel asks of the apps under pm2: the list, start, stop, the memory they may take, and a
// new daemon after an update. The connection is in pm2-client.ts, its rest in pm2-rest.ts.
import { tmpEnv } from '../app-tmp.ts';
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { withoutPm2Names } from '../../../src/lib/shared/pm2-env.ts';
import { resolveGroup, resolveUser } from '../account-ids.ts';
import { appDirOf, secureAppDir } from '../app-dir.ts';
import { APPS_GROUP, placeApps } from '../app-groups.ts';
import { type Held, holdMemory } from '../app-memory.ts';
import {
	pm2Launch,
	reloadInstances,
	runnerInstances,
	treeMemory,
	withInstances
} from '../cluster.ts';
import { exec } from '../exec.ts';
import { log } from '../log.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { forgetStarts } from '../os/units.ts';
import {
	atRest,
	call,
	cb1,
	cb2,
	type Description,
	PM2_HOME,
	PM2_UNIT,
	type StartOptions,
	toProcess,
	unitActive,
	whileRenewing
} from '../pm2-client.ts';
import { inTurn, restDeps, restPm2, wake } from '../pm2-rest.ts';
import { type Monitored, saveList } from '../pm2-saved.ts';
import { watchLoop } from '../watch-loop.ts';
import { errLogStart } from './pm2-logs.ts';
import { defineOp } from './registry.ts';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

/** Asked for and written one after the other: an older list must not come over a newer one. */
const savePm2List = (): Promise<void> =>
	oneAtATime('pm2:list', () =>
		call('list to save', async (a) =>
			saveList(
				PM2_HOME,
				await cb2<Monitored[]>((cb) => a.Client.executeRemote('getMonitorData', {}, cb))
			)
		)
	);

/** With what the instances of an app use counted in. */
const measured = (list: Description[]) => withInstances(list.map(toProcess));

/** At rest and not being woken: there is no process to ask about. */
const resting = async (): Promise<boolean> => (await atRest()) && !(await unitActive());

defineOp('pm2.list', async () => {
	if (await resting()) return { processes: [] };
	const list = await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)));
	// apps that came back with nobody starting them through the agent (pm2 brought up by hand long
	// after the agent): their limits are held from the first time anybody looks at the list
	if (limited(list).length > 0) watchLimits();
	return { processes: await measured(list) };
});

/** The processes pm2 started under these names and that run now. */
export async function pidsOf(names: readonly string[]): Promise<number[]> {
	if (await resting()) return [];
	const list = await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)));
	return list.map(toProcess).flatMap((p) => (names.includes(p.name) && p.pid ? [p.pid] : []));
}

defineOp('pm2.describe', async ({ name }) => ({
	processes: (await resting())
		? []
		: await measured(
				await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)))
			)
}));

/** `KEY=value` entries of a NUL-separated environment block (`/proc/<pid>/environ`). */
export function parseEnviron(block: Buffer | string): string[] {
	return String(block)
		.split('\0')
		.filter((e) => e.includes('=') && !e.startsWith('ATC_CLUSTER_'))
		.slice(0, 4000);
}

defineOp('pm2.env', async ({ name }) => {
	const list = await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)));
	const out: { pmId: number; pid: number; env: string[] }[] = [];
	for (const p of list.map(toProcess)) {
		if (!p.pid) continue;
		// the process may have ended since the list: it is then left out
		const block = await readFile(`/proc/${p.pid}/environ`).catch(() => null);
		if (block) out.push({ pmId: p.pmId, pid: p.pid, env: parseEnviron(block) });
	}
	return { processes: out };
});

defineOp('apps.secure', async ({ dir, user }) => {
	if (appDirOf(`${dir}/logs`) !== dir) throw new AgentError('bad_request', `${dir}: not an app's`);
	await secureAppDir(dir, { uid: await resolveUser(user), gid: await resolveGroup(user) });
	return { ok: true as const };
});

defineOp('pm2.start', (p) => inTurn(() => startApp(p)));

async function startApp(p: OpParams<'pm2.start'>): Promise<OpResult<'pm2.start'>> {
	const uid = await resolveUser(p.user); // fail early with not_found
	const gid = await resolveGroup(p.user).catch(() => undefined);
	const dir = appDirOf(p.logDir);
	if (dir === null || uid === 0) throw new AgentError('bad_request', `${p.logDir}: not an app's`);
	// pm2 opens the logs as root: the app must not be able to put something else in their place
	await secureAppDir(dir, { uid, gid: gid ?? uid });
	// before the first question to pm2: at rest it has no daemon to answer one
	await wake(restDeps);
	const { env: launchEnv, ...launch } = pm2Launch(p);
	const logs = p.logName ? `${p.logName}.` : '';
	const opts: StartOptions = {
		name: p.name,
		...launch,
		cwd: p.cwd,
		interpreter: p.interpreter ?? 'node',
		// never pm2's cluster mode: it starts the app's code as root (cluster.ts)
		exec_mode: 'fork',
		instances: 1,
		// The daemon's own environment is merged first; set the identity vars explicitly so they are not root's.
		env: {
			HOME: p.cwd,
			USER: p.user,
			LOGNAME: p.user,
			PATH: '/usr/local/bin:/usr/bin:/bin',
			...(await tmpEnv(dir, uid)),
			...withoutPm2Names(p.env).env,
			...launchEnv
		},
		filter_env: true,
		uid: p.user,
		...(gid !== undefined ? { gid } : {}),
		out_file: `${p.logDir}/${logs}out.log`,
		error_file: `${p.logDir}/${logs}err.log`,
		merge_logs: true,
		kill_timeout: p.killTimeoutMs,
		autorestart: p.autorestart,
		...restartOptions(p.restart),
		...(p.cronRestart ? { cron_restart: p.cronRestart } : {})
	};
	if (p.replace) {
		const existing = await call('describe', (a) =>
			cb2<Description[]>((cb) => a.describe(p.name, cb))
		);
		if (existing.length) await call('delete', (a) => cb1((cb) => a.delete(p.name, cb)));
	}
	const before = await stat(opts.error_file as string).catch(() => null);
	errLogStart.set(p.name, before?.size ?? 0);
	// room for this one too, before it takes any: during a deploy the version of before still runs
	await holdAppMemory({
		name: p.name,
		pm2_env: { ...launchEnv, ...launch, pm_exec_path: launch.script, uid }
	}).catch((err: unknown) => log.warn({ err, name: p.name }, 'the memory limit was not raised'));
	// `start` resolves with the raw child process, not a description: re-describe for the normalized shape.
	await call('start', (a) => cb2<Description[]>((cb) => a.start(opts, cb)), 60_000);
	const procs = await call('describe', (a) => cb2<Description[]>((cb) => a.describe(p.name, cb)));
	await savePm2List();
	if (p.maxMemoryRestart) watchLimits();
	// or at the next look (app-groups.ts)
	void placeApps()
		.then(() => holdAppMemory())
		.catch((err: unknown) =>
			log.warn({ err, name: p.name }, 'pm2 app without its memory limit yet')
		);
	log.info({ name: p.name, user: p.user }, 'pm2 app started');
	return { ok: true as const, processes: procs.map(toProcess) };
}

/** Holds the group of each app to the memory it may take; nothing to do while pm2 does not run. */
export async function holdAppMemory(coming?: Held): Promise<void> {
	if (!(await unitActive())) return;
	const list = await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)));
	await holdMemory(coming ? [...list, coming] : list, APPS_GROUP);
}

/** First wait before a crashed process is started again; pm2 grows it by half each time, to 15 s. */
export const BACKOFF_MS = 100;

/**
 * pm2's options for starting a process again. Its own default has no wait at all and gives up
 * only on a process that lives less than a second: an app that runs a few seconds and crashes
 * (no database to connect to) was started again for ever, at once. Every app
 * gets a growing wait unless its ecosystem file asked for a fixed one.
 */
export const restartOptions = (
	r: { backoffMs?: number; delayMs?: number; maxRestarts?: number; minUptimeMs?: number } = {}
): Record<string, number> => ({
	...(r.delayMs !== undefined && r.backoffMs === undefined
		? { restart_delay: r.delayMs }
		: { exp_backoff_restart_delay: r.backoffMs ?? BACKOFF_MS }),
	...(r.maxRestarts !== undefined ? { max_restarts: r.maxRestarts } : {}),
	...(r.minUptimeMs !== undefined ? { min_uptime: r.minUptimeMs } : {})
});

const WATCH_MS = 30_000;

/** The processes whose limit is held here: one is set, and the runner does not hold it itself. */
export const limited = (list: readonly Description[]): Description[] =>
	list.filter(
		(d) => Number(d.pm2_env?.max_memory_restart) > 0 && runnerInstances(d.pm2_env ?? {}) === null
	);

/**
 * pm2 holds a process to its memory limit by its own use alone: an app started through npm, or one
 * that works in child processes, went past it unseen. Those are measured with their children.
 */
async function enforceLimits(): Promise<number> {
	const list = await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)));
	const held = limited(list);
	await eachHeld(
		held.map((d) => d.name ?? ''),
		async (name) => {
			const d = held.find((x) => (x.name ?? '') === name);
			if (!d?.pid || d.pm2_env?.status !== 'online') return;
			const limit = Number(d.pm2_env.max_memory_restart);
			const below = await treeMemory(d.pid);
			if (below === null) return;
			const used = (d.monit?.memory ?? 0) + below;
			if (used <= limit) return;
			log.warn({ name, used, limit }, 'pm2 app over its memory limit, restarted');
			await call('restart', (a) => cb1((cb) => a.restart(name, { updateEnv: false }, cb)), 60_000);
		}
	);
	return held.length;
}

/** Looks in a row that failed for an app, by name: said louder once it goes on. */
const limitFailures = new Map<string, number>();

/**
 * One app at a time, each on its own: an app that could not be measured or restarted used to end
 * the round for all that came after it, and nothing was written anywhere. The
 * failure is logged with the name of the app, as an error from the third look in a row on.
 */
export async function eachHeld(
	names: readonly string[],
	look: (name: string) => Promise<void>,
	say: Pick<typeof log, 'warn' | 'error'> = log,
	failures: Map<string, number> = limitFailures
): Promise<void> {
	for (const name of [...failures.keys()]) if (!names.includes(name)) failures.delete(name);
	for (const name of names) {
		try {
			await look(name);
			failures.delete(name);
		} catch (err) {
			const times = (failures.get(name) ?? 0) + 1;
			failures.set(name, times);
			const line = { err, name, times };
			if (times >= 3) say.error(line, 'pm2: the memory limit of an app is not being held');
			else say.warn(line, 'pm2: the memory limit of an app could not be looked at');
		}
	}
}

/**
 * Looks every half minute, only while an app has a limit; five minutes without one and it rests.
 * Armed when the agent starts, after pm2 was renewed and when an app is started with a limit.
 */
const limits = watchLoop({
	name: 'pm2-limits',
	look: enforceLimits,
	everyMs: WATCH_MS,
	idleRounds: 10,
	maxEveryMs: 10 * 60_000
});

export const watchLimits = (): void => limits.arm();

/** Replaces the instances of an app in turn; false when it does not run under the runner. */
async function reloadRunner(name: string): Promise<boolean> {
	const list = await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)));
	const runners = list.filter((d) => runnerInstances(d.pm2_env ?? {}) !== null);
	const online = runners.filter((d) => d.pid && d.pm2_env?.status === 'online');
	for (const d of online) await reloadInstances(d.pid!);
	return online.length > 0;
}

defineOp('pm2.action', async ({ name, action }) => {
	const reloaded = action === 'reload' && (await reloadRunner(name));
	if (!reloaded)
		await call(
			action,
			(a) => {
				if (action === 'stop') return cb1((cb) => a.stop(name, cb));
				if (action === 'restart') return cb1((cb) => a.restart(name, { updateEnv: true }, cb));
				if (action === 'reload') return cb1((cb) => a.reload(name, { updateEnv: true }, cb));
				return cb1((cb) => a.delete(name, cb));
			},
			120_000
		);
	await savePm2List();
	// a name that is gone needs no place in its log any more
	if (action === 'delete') {
		errLogStart.delete(name);
		// the last one gone: the daemon has nothing left to hold
		void restPm2();
		// what it was given is not left to the version that stays
		void holdAppMemory().catch(() => undefined);
	}
	const procs =
		action === 'delete'
			? []
			: await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)));
	return { ok: true as const, processes: procs.map(toProcess) };
});

/** Names that ran before and have no running process now. */
export const notBack = (before: readonly Description[], now: readonly Description[]): string[] => {
	const up = (list: readonly Description[]) =>
		new Set(list.filter((d) => d.pid && d.pm2_env?.status === 'online').map((d) => d.name));
	const after = up(now);
	return [...up(before)].filter((name) => !after.has(name)).sort();
};

const RENEW_WAIT_MS = 60_000;

defineOp('pm2.renew', async () => {
	if (await resting()) return { restored: 0, missing: [] };
	const list = () => call('list', (a) => cb2<Description[]>((cb) => a.list(cb)));
	let before: Description[] = [];
	if (await unitActive()) {
		before = await list();
		// what the new daemon brings back: the list as it is now, stopped apps stay stopped
		await savePm2List();
	}
	await whileRenewing(async () => {
		await forgetStarts(PM2_UNIT);
		await exec('systemctl', ['restart', PM2_UNIT], { timeoutMs: 180_000 });
	});
	const until = Date.now() + RENEW_WAIT_MS;
	let now = await list();
	while (notBack(before, now).length > 0 && Date.now() < until) {
		await sleep(1000);
		now = await list();
	}
	const missing = notBack(before, now);
	// the apps are back under a new daemon: their limits are looked at again
	watchLimits();
	log.info({ restored: now.length, missing }, 'pm2 restarted from the active release');
	return { restored: now.length, missing };
});

defineOp('pm2.save', async () => {
	if (await resting()) return { ok: true as const };
	await savePm2List();
	return { ok: true as const };
});

defineOp('pm2.flush', async ({ name }) => {
	await call('flush', (a) => cb1((cb) => a.flush(name, cb)));
	return { ok: true as const };
});
