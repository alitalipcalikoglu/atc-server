// pm2 through its programmatic API. The daemon belongs to pm2-root.service; the agent never starts one
// (pm2.connect would otherwise spawn a daemon inside the agent's cgroup). Every call has a timeout.
import { setTimeout as sleep } from 'node:timers/promises';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { defineOp, type OpContext } from './registry.ts';
import { ANSWER_BYTES, cutLine, newestThatFit } from '../answer-fit.ts';
import { APPS_GROUP, placeApps } from '../app-groups.ts';
import { holdMemory, type Held } from '../app-memory.ts';
import { LIMITS_LOOP, watchLoop } from '../watch-loop.ts';
import { exec } from '../exec.ts';
import { forgetStarts } from '../os/units.ts';
import { resolveGroup, resolveUser } from '../account-ids.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams, OpResult, Pm2Process } from '../../../src/lib/shared/agent/ops.ts';
import { withoutPm2Names } from '../../../src/lib/shared/pm2-env.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { saveList, savedCount, type Monitored } from '../pm2-saved.ts';
import { appDirOf, secureAppDir } from '../app-dir.ts';
import {
	descendantsOf,
	pm2Launch,
	reloadInstances,
	runnerInstances,
	treeMemory,
	withInstances
} from '../cluster.ts';
import { log } from '../log.ts';

export const PM2_UNIT = 'pm2-root.service';
export const PM2_HOME = process.env.PM2_HOME ?? '/root/.pm2';

// pm2's types omit uid/gid; declare the subset we use.
type StartOptions = Record<string, unknown>;
type Pm2Env = Record<string, unknown> & {
	status?: string;
	pm_uptime?: number;
	restart_time?: number;
	unstable_restarts?: number;
	pm_cwd?: string;
	pm_exec_path?: string;
	args?: string[];
	exec_mode?: string;
	instances?: number;
	uid?: string | number;
	username?: string;
	exec_interpreter?: string;
	pm_out_log_path?: string;
	pm_err_log_path?: string;
	version?: string;
	autorestart?: boolean;
};
type Description = {
	name: string;
	pm_id: number;
	pid?: number;
	monit?: { memory?: number; cpu?: number };
	pm2_env?: Pm2Env;
};
type Bus = { on: (ev: string, cb: (packet: unknown) => void) => void; close: () => void };
type Api = {
	connect: (noDaemon: boolean, cb: (err: Error | null) => void) => void;
	disconnect: () => void;
	list: (cb: (err: Error | null, list: Description[]) => void) => void;
	describe: (name: string, cb: (err: Error | null, list: Description[]) => void) => void;
	start: (opts: StartOptions, cb: (err: Error | null, procs: Description[]) => void) => void;
	stop: (name: string, cb: (err: Error | null) => void) => void;
	restart: (name: string, opts: { updateEnv: boolean }, cb: (err: Error | null) => void) => void;
	reload: (name: string, opts: { updateEnv: boolean }, cb: (err: Error | null) => void) => void;
	delete: (name: string, cb: (err: Error | null) => void) => void;
	flush: (name: string, cb: (err: Error | null) => void) => void;
	Client: {
		executeRemote: (
			method: 'getMonitorData',
			params: Record<string, never>,
			cb: (err: Error | null, list: Monitored[]) => void
		) => void;
	};
	launchBus: (cb: (err: Error | null, bus: Bus) => void) => void;
};

import { createRequire as mkRequire } from 'node:module';
import { gapLine, LineMeter } from '../output-flow.ts';
export const agentRequire = mkRequire(import.meta.url);
let api: Api | null = null;
function load(): Api {
	if (!api) {
		process.env.PM2_HOME = PM2_HOME;
		api = agentRequire('pm2') as Api;
	}
	return api;
}

const asError = (e: unknown): Error =>
	e instanceof Error
		? e
		: new Error(Array.isArray(e) ? String((e[0] as Error)?.message ?? e[0]) : String(e));

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
	return new Promise((resolve, reject) => {
		const t = setTimeout(() => reject(new AgentError('timeout', `pm2 ${what} timed out`)), ms);
		p.then(
			(v) => {
				clearTimeout(t);
				resolve(v);
			},
			(e: unknown) => {
				clearTimeout(t);
				reject(asError(e));
			}
		);
	});
}
const cb1 = (fn: (cb: (err: Error | null) => void) => void) =>
	new Promise<void>((res, rej) => fn((e) => (e ? rej(e) : res())));
const cb2 = <T>(fn: (cb: (err: Error | null, v: T) => void) => void) =>
	new Promise<T>((res, rej) => fn((e, v) => (e ? rej(e) : res(v))));

/**
 * pm2 at rest. Its daemon ran from the installation on, on servers that host no app under it too:
 * tens of megabytes for nothing. With no process left the agent stops the unit
 * and leaves this file; the unit does not start while it is there (`ConditionPathExists=!` in
 * install/pm2-root.service), so a restart of the server keeps it at rest. The first app that is
 * started takes the file away and starts the unit. Without the file everything is as it was: a
 * server whose apps must come back at boot never depends on this file being written.
 */
export const PM2_REST_MARK = '/opt/atc-server/pm2-idle';
const PM2_RELEASE_RECORD = '/opt/atc-server/pm2-release';
export type RestDeps = {
	marked: () => Promise<boolean>;
	active: () => Promise<boolean>;
	/** How many processes pm2 holds, stopped ones and its modules included. */
	count: () => Promise<number>;
	mark: () => Promise<void>;
	unmark: () => Promise<void>;
	stop: () => Promise<void>;
	start: () => Promise<void>;
};
/** Stops pm2 when it holds nothing. Whether it was stopped. */
export async function restIfEmpty(d: RestDeps): Promise<boolean> {
	if (!(await d.active()) || (await d.count()) > 0) return false;
	await d.mark();
	try {
		await d.stop();
	} catch (err) {
		// still running: it must come back at the next boot
		await d.unmark();
		throw err;
	}
	return true;
}
/** Before an app is started: pm2 back from its rest. */
export async function wake(d: RestDeps): Promise<void> {
	if (!(await d.marked())) return;
	await d.unmark();
	if (!(await d.active())) await d.start();
}
/** Starting an app and stopping pm2 for having none: one at a time. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
	const next = turn.then(fn, fn);
	turn = next.catch(() => undefined);
	return next;
};
export const atRest = (): Promise<boolean> =>
	stat(PM2_REST_MARK).then(
		() => true,
		() => false
	);
const restDeps: RestDeps = {
	marked: atRest,
	active: () => unitActive(),
	// What pm2 holds now, or was to bring back: a daemon that came up without its apps (a start
	// that failed, a list read too early) holds none, and was put to rest with apps saved for it.
	count: async () =>
		Math.max(
			(await call('list', (a) => cb2<Description[]>((cb) => a.list(cb)))).length,
			await savedCount(PM2_HOME)
		),
	mark: () => writeFile(PM2_REST_MARK, '', { mode: 0o644 }),
	unmark: () => rm(PM2_REST_MARK, { force: true }),
	stop: async () => {
		resetConnection();
		await exec('systemctl', ['stop', PM2_UNIT], { timeoutMs: 60_000 });
		// no daemon runs from a release any more: that release need not be kept for it
		await rm(PM2_RELEASE_RECORD, { force: true });
	},
	start: async () => {
		await forgetStarts(PM2_UNIT);
		await exec('systemctl', ['start', PM2_UNIT], { timeoutMs: 180_000 });
	}
};
/** Puts pm2 to rest if it holds nothing; a failure is written down and changes nothing. */
export const restPm2 = (): Promise<boolean> =>
	inTurn(() => restIfEmpty(restDeps)).then(
		(rested) => {
			if (rested) log.info('pm2 holds no process: stopped until an app is started');
			return rested;
		},
		(err: unknown) => {
			log.warn({ err }, 'pm2 could not be put to rest');
			return false;
		}
	);

export async function unitActive(): Promise<boolean> {
	const r = await exec('systemctl', ['is-active', PM2_UNIT], { okCodes: [0, 3] });
	return r.stdout.trim() === 'active';
}

let connected = false;
/** pm2 is being restarted: nothing attaches to the daemon that goes away. */
let renewing = false;
async function connect(): Promise<Api> {
	const a = load();
	if (renewing) throw new AgentError('conflict', 'pm2 is restarting');
	if (connected) return a;
	if (!(await unitActive()))
		throw (await atRest())
			? new AgentError('not_found', 'no process runs under pm2')
			: new AgentError('conflict', `${PM2_UNIT} is not running`);
	// connect(true) = no-daemon mode is NOT what we want; connect(false) with a daemon already up only attaches.
	await withTimeout(
		cb1((cb) => a.connect(false, cb)),
		10_000,
		'connect'
	);
	connected = true;
	return a;
}
export function resetConnection() {
	if (connected) {
		try {
			api?.disconnect();
		} catch {
			/* ignore */
		}
	}
	connected = false;
}

const toError = (e: unknown): AgentError => {
	if (e instanceof AgentError) return e;
	const msg =
		e instanceof Error
			? e.message
			: Array.isArray(e)
				? String((e[0] as Error)?.message ?? e[0])
				: String(e);
	if (/not found|doesn't exist|does not exist/i.test(msg)) return new AgentError('not_found', msg);
	return new AgentError('exec_failed', `pm2: ${msg}`);
};

/** The words the panel starts a PHP app with (apps/start-php.ts): the script, then the version. */
const phpOf = (args: unknown): { php?: string } =>
	Array.isArray(args) && /\/php-server\.sh$/.test(String(args[0])) && typeof args[1] === 'string'
		? { php: args[1] }
		: {};

export function toProcess(d: Description): Pm2Process {
	const env = d.pm2_env ?? {};
	const instances = runnerInstances(env);
	return {
		// (a daemon from before install/pm2-no-channel.cjs let an app put anything here)
		name: typeof d.name === 'string' ? d.name : `#${d.pm_id}`,
		pmId: d.pm_id,
		pid: d.pid && d.pid > 0 ? d.pid : null,
		status: env.status ?? 'unknown',
		restarts: env.restart_time ?? 0,
		unstableRestarts: env.unstable_restarts ?? 0,
		uptimeMs:
			env.status === 'online' && env.pm_uptime ? Math.max(0, Date.now() - env.pm_uptime) : null,
		cpuPct: d.monit?.cpu ?? 0,
		memoryBytes: d.monit?.memory ?? 0,
		execMode: instances ? 'cluster' : (env.exec_mode ?? 'fork_mode').replace('_mode', ''),
		instances: instances ?? (typeof env.instances === 'number' ? env.instances : 1),
		cwd: env.pm_cwd ?? null,
		script: (instances ? env.args?.[0] : env.pm_exec_path) ?? null,
		user: env.uid !== undefined ? String(env.uid) : (env.username ?? null),
		interpreter: env.exec_interpreter ?? null,
		outLog: env.pm_out_log_path ?? null,
		errLog: env.pm_err_log_path ?? null,
		version: env.version ?? null,
		scheduled: env.autorestart === false,
		...phpOf(env.args)
	};
}

async function call<T>(what: string, fn: (a: Api) => Promise<T>, ms = 30_000): Promise<T> {
	const a = await connect();
	try {
		return await withTimeout(fn(a), ms, what);
	} catch (e) {
		if (e instanceof AgentError && e.code === 'timeout') resetConnection();
		throw toError(e);
	}
}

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

/** Where the error log of a process ended when it was last started here: what follows is of this start. */
const errLogStart = new Map<string, number>();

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
			const children = (await descendantsOf(d.pid)).length;
			if (children === 0) return;
			const used = (d.monit?.memory ?? 0) + (await treeMemory(d.pid));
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
	name: LIMITS_LOOP,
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
	resetConnection();
	renewing = true;
	try {
		await forgetStarts(PM2_UNIT);
		await exec('systemctl', ['restart', PM2_UNIT], { timeoutMs: 180_000 });
	} finally {
		renewing = false;
	}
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

/** The last lines of a file; with `from`, only of what was written after that many bytes. */
export async function tailLines(file: string | null, lines: number, from = 0): Promise<string[]> {
	if (!file) return [];
	const size = from > 0 ? ((await stat(file).catch(() => null))?.size ?? 0) : 0;
	// smaller than it was: the log was rotated since, so everything in it is new
	const args = from > 0 && size >= from ? ['-c', `+${from + 1}`] : ['-n', String(lines)];
	const r = await exec('tail', [...args, '--', file], {
		okCodes: [0, 1],
		maxOutputBytes: 16 * 1024 * 1024
	}).catch(() => null);
	return r
		? r.stdout
				.split('\n')
				.filter((l) => l.length > 0)
				.slice(-lines)
		: [];
}

defineOp('pm2.logs', async ({ name, lines, sinceStart }) => {
	const [d] = (await call('describe', (a) => cb2<Description[]>((cb) => a.describe(name, cb)))).map(
		toProcess
	);
	if (!d) throw new AgentError('not_found', `pm2 process ${name} not found`);
	const [out, err] = await Promise.all([
		tailLines(d.outLog, lines),
		tailLines(d.errLog, lines, sinceStart ? errLogStart.get(name) : 0)
	]);
	// both lists in one answer: each gets half of the room, the newest lines of each
	return {
		out: newestThatFit(out.map(cutLine), ANSWER_BYTES / 2),
		err: newestThatFit(err.map(cutLine), ANSWER_BYTES / 2)
	};
});

defineOp('pm2.follow', async ({ name }, ctx: OpContext) => {
	const a = await connect();
	const bus = await withTimeout(
		cb2<Bus>((cb) => a.launchBus(cb)),
		10_000,
		'launchBus'
	);
	return new Promise((resolve) => {
		const nameOf = (packet: unknown) => (packet as { process?: { name?: string } })?.process?.name;
		// `name` alone or every `name:<entry>` process of an app started from an ecosystem file
		const forName = (packet: unknown) => {
			const n = nameOf(packet);
			return n === name || (typeof n === 'string' && n.startsWith(`${name}:`));
		};
		// pm2 hands its lines on as they come and cannot be told to wait: they are measured
		type Followed = { stream: 'out' | 'err' | 'event'; line: string; at: string; process?: string };
		const meter = new LineMeter<Followed>(
			(l) => ctx.emit('log', l),
			(n) => ({ stream: 'err', line: gapLine(n), at: new Date().toISOString() })
		);
		const emit = (stream: Followed['stream'], line: string, packet: unknown) =>
			meter.push({ stream, line, at: new Date().toISOString(), process: nameOf(packet) });
		bus.on(
			'log:out',
			(p) => forName(p) && emit('out', String((p as { data: string }).data).replace(/\n$/, ''), p)
		);
		bus.on(
			'log:err',
			(p) => forName(p) && emit('err', String((p as { data: string }).data).replace(/\n$/, ''), p)
		);
		bus.on(
			'process:event',
			(p) =>
				forName(p) &&
				emit(
					'event',
					`${(p as { event: string }).event}${(p as { manually?: boolean }).manually ? ' (manual)' : ''}`,
					p
				)
		);
		const stop = () => {
			try {
				bus.close();
			} catch {
				/* ignore */
			}
			meter.flush();
			resolve({ ended: true as const });
		};
		bus.on('pm2:kill', stop);
		ctx.signal.addEventListener('abort', stop, { once: true });
	});
});
