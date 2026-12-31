// pm2 through its programmatic API. The daemon belongs to pm2-root.service; the agent never starts one
// (pm2.connect would otherwise spawn a daemon inside the agent's cgroup). Every call has a timeout.
import type { Pm2Process } from '../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { runnerInstances } from './cluster.ts';
import { isActive } from './os/units.ts';
import type { Monitored } from './pm2-saved.ts';
import { stat } from 'node:fs/promises';
import { createRequire as mkRequire } from 'node:module';

export const PM2_UNIT = 'pm2-root.service';

export const PM2_HOME = process.env.PM2_HOME ?? '/root/.pm2';

// pm2's types omit uid/gid; declare the subset we use.
export type StartOptions = Record<string, unknown>;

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

export type Description = {
	name: string;
	pm_id: number;
	pid?: number;
	monit?: { memory?: number; cpu?: number };
	pm2_env?: Pm2Env;
};

export type Bus = { on: (ev: string, cb: (packet: unknown) => void) => void; close: () => void };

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

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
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

export const cb1 = (fn: (cb: (err: Error | null) => void) => void) =>
	new Promise<void>((res, rej) => fn((e) => (e ? rej(e) : res())));

export const cb2 = <T>(fn: (cb: (err: Error | null, v: T) => void) => void) =>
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

export const atRest = (): Promise<boolean> =>
	stat(PM2_REST_MARK).then(
		() => true,
		() => false
	);

export const unitActive = (): Promise<boolean> => isActive(PM2_UNIT);

let connected = false;

/** pm2 is being restarted: nothing attaches to the daemon that goes away. */
let renewing = false;
/** Runs what restarts the daemon. */
export async function whileRenewing(work: () => Promise<unknown>): Promise<void> {
	resetConnection();
	renewing = true;
	try {
		await work();
	} finally {
		renewing = false;
	}
}

export async function connect(): Promise<Api> {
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

export async function call<T>(what: string, fn: (a: Api) => Promise<T>, ms = 30_000): Promise<T> {
	const a = await connect();
	try {
		return await withTimeout(fn(a), ms, what);
	} catch (e) {
		if (e instanceof AgentError && e.code === 'timeout') resetConnection();
		throw toError(e);
	}
}
