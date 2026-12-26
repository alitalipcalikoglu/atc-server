// Runtime side of hosted apps: the pm2 process behind an app, its logs and the Node runtimes the
// agent keeps under /opt/atc-server/runtimes. Under ATC_E2E_FAKE_STATS=1 everything is an
// in-memory fake so the UI can be exercised without pm2.
import { appOfProcess, ownsProcess, pm2Name } from '#lib/server/apps/app-names.js';
import { changeProcess, inAppTurn, PM2_OPS } from '#lib/server/apps/app-turn.js';
import { stripVTControlCharacters } from 'node:util';
import { errMessage } from '#lib/server/platform/error-text.js';
import { fake } from '#lib/server/fake.js';
import { APPS_DIR } from '#lib/shared/paths.js';
import type { ProcessSummary } from '#lib/apps.js';
import { standsFor } from '#lib/server/agent/checked.js';
import { agent } from '#lib/server/agent/client.js';
import { agentHooks } from '#lib/server/agent/hooks.js';
import { Cached } from '#lib/server/platform/cache.js';
import { followOp, type FollowEnd } from '#lib/server/agent/stream.js';
import { appEnv, type AppRow } from '#lib/server/apps/apps.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { pickNodeRelease, type NodeRelease } from '#lib/shared/node-range.js';

export type AppProcess = OpResult<'pm2.describe'>['processes'][number];
export type AppAction = 'restart' | 'reload' | 'stop' | 'delete';
export type LogLine = { stream: 'out' | 'err' | 'event'; line: string; at: string };
export type Runtime = OpResult<'runtime.list'>['runtimes'][number];
export const RUNTIME_INSTALL_JOB = 'runtime.install';

// ---- fake state --------------------------------------------------------------------------------
const fakeProcesses = new Map<string, AppProcess>();
// what nodejs.org lists, pre-release and lines past their end included
const FAKE_DIST: NodeRelease[] = [
	{ version: 'v27.0.0-alpha.0.4.0', lts: false, date: new Date().toISOString() },
	{ version: 'v26.15.0', lts: false, date: new Date().toISOString() },
	// v16.11.0 … v25.11.0: even lines are LTS; 22 and up still get releases
	...Array.from({ length: 10 }, (_, i): NodeRelease => {
		const major = 25 - i;
		return {
			version: `v${major}.11.0`,
			lts: major % 2 === 0 ? `lts-${major}` : false,
			date: major >= 22 ? new Date().toISOString() : '2025-03-01'
		};
	})
];

const fakeRuntimes: Runtime[] = [
	{
		version: 'v26.15.0',
		path: '/opt/atc-server/runtimes/v26.15.0',
		bin: '/opt/atc-server/runtimes/v26.15.0/bin/node'
	}
];

/** The fields the UI shows, as plain data for page loads. */
export const summarizeProcess = (p: AppProcess): ProcessSummary => ({
	status: p.status,
	pid: p.pid,
	uptimeMs: p.uptimeMs,
	restarts: p.restarts,
	memoryBytes: p.memoryBytes,
	cpuPct: p.cpuPct,
	execMode: p.execMode,
	instances: p.instances,
	interpreter: p.interpreter
});

export function fakeProcessFor(name: string, status = 'online'): AppProcess {
	return {
		name,
		pmId: 0,
		pid: status === 'online' ? 4242 : null,
		status,
		restarts: 1,
		unstableRestarts: 0,
		uptimeMs: status === 'online' ? 3_600_000 : null,
		cpuPct: 0.4,
		memoryBytes: 61_000_000,
		execMode: 'fork',
		instances: 1,
		cwd: `${APPS_DIR}/${name.replace(/^app-/, '')}/current`,
		script: 'server.js',
		user: name,
		interpreter: fakeRuntimes[0].bin,
		outLog: `${APPS_DIR}/${name.replace(/^app-/, '')}/logs/out.log`,
		errLog: `${APPS_DIR}/${name.replace(/^app-/, '')}/logs/err.log`,
		version: '1.0.0'
	};
}

/** Test seam: the E2E fake marks an app as started (what a deploy would do). */
export function fakeSetProcess(name: string, status: string | null): void {
	if (status === null) fakeProcesses.delete(name);
	else fakeProcesses.set(name, fakeProcessFor(name, status));
}
export const fakeProcessNames = (id: string): string[] =>
	[...fakeProcesses.keys()].filter((n) => ownsProcess(id, n));

// ---- process -----------------------------------------------------------------------------------
/** Worst status first: one errored worker makes the app errored, one stopped one makes it stopped. */
const STATUS_RANK = ['errored', 'stopping', 'launching', 'waiting restart', 'stopped', 'online'];
const rank = (status: string) => {
	const i = STATUS_RANK.indexOf(status);
	return i < 0 ? 0 : i;
};

/** The entry name shown for a process: what follows `app-<id>:`, or null for the single process. */
export const entryName = (id: string, processName: string): string | null =>
	processName.startsWith(`${pm2Name(id)}:`) ? processName.slice(pm2Name(id).length + 1) : null;

/** One summary for an app that runs several pm2 processes (ecosystem entries): sums and the worst status. */
export function aggregateProcesses(all: readonly AppProcess[]): AppProcess | null {
	// a nightly job that has finished does not make the app stopped
	const steady = all.filter((p) => !p.scheduled || p.status === 'errored');
	const list = steady.length ? steady : all;
	if (list.length === 0) return null;
	if (list.length === 1) return list[0];
	const worst = [...list].sort((a, b) => rank(a.status) - rank(b.status))[0];
	const online = list.filter((p) => p.status === 'online');
	return {
		...worst,
		pid: online[0]?.pid ?? null,
		uptimeMs: online.length
			? Math.min(...online.map((p) => p.uptimeMs ?? Number.MAX_SAFE_INTEGER))
			: null,
		restarts: list.reduce((a, p) => a + p.restarts, 0),
		unstableRestarts: list.reduce((a, p) => a + p.unstableRestarts, 0),
		cpuPct: list.reduce((a, p) => a + p.cpuPct, 0),
		memoryBytes: list.reduce((a, p) => a + p.memoryBytes, 0),
		instances: list.reduce((a, p) => a + p.instances, 0)
	};
}

/**
 * pm2's process list, read once for everyone asking within a few seconds (the minute samples, the
 * apps list, an app page): pm2 answers from its daemon, and each `jlist` costs it a full walk.
 * Any op that starts, stops or replaces processes drops the reading at once.
 */
const pm2List = new Cached(
	'pm2.list',
	['apps', 'app'],
	3_000,
	async () => (await agent.call('pm2.list', {}, { timeoutMs: 15_000 })).processes
);
agentHooks.done.push((op) => {
	if ((PM2_OPS[op as keyof typeof PM2_OPS] ?? 'reads') !== 'reads') pm2List.invalidate();
});

// the E2E fake changes in memory and costs nothing to read: never cached
const allProcesses = (): Promise<AppProcess[]> =>
	fake()
		? Promise.resolve(standsFor('pm2.list', { processes: [...fakeProcesses.values()] }).processes)
		: pm2List.get();

/** Every pm2 process of the app (one, or one per ecosystem entry), entry names first. */
export async function appProcessList(row: Pick<AppRow, 'id'>): Promise<AppProcess[]> {
	return (await allProcesses())
		.filter((p) => ownsProcess(row.id, p.name))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export async function appProcess(row: Pick<AppRow, 'id'>): Promise<AppProcess | null> {
	return aggregateProcesses(await appProcessList(row));
}

/** Aggregated process per app id. */
export async function appProcesses(
	ids: readonly string[]
): Promise<Map<string, AppProcess | null>> {
	// one pass over the list: each process goes to the app its name belongs to
	const byApp = new Map<string, AppProcess[]>();
	for (const p of await allProcesses()) {
		const id = appOfProcess(p.name);
		if (id !== null) byApp.set(id, [...(byApp.get(id) ?? []), p]);
	}
	return new Map(ids.map((id) => [id, aggregateProcesses(byApp.get(id) ?? [])]));
}

/** How many apps have a running process. */
export const runningApps = async (): Promise<number> =>
	new Set(
		(await allProcesses())
			.filter((p) => p.status === 'online')
			.map((p) => appOfProcess(p.name) ?? p.name)
	).size;

export type RuntimeEnv = { process: string; entry: string | null; pid: number; env: string[] };

/** The environment each running process of the app was started with, entries sorted by name. */
export async function appRuntimeEnv(row: AppRow): Promise<RuntimeEnv[]> {
	const running = (await appProcessList(row)).filter((p) => p.pid);
	// one entry per name (the first wins, as for getenv), sorted by name
	const sorted = (env: string[]) =>
		[...new Map(env.map((e) => [e.slice(0, e.indexOf('=')), e] as const).reverse()).values()].sort(
			(a, b) => a.localeCompare(b)
		);
	if (fake())
		return running.map((p) => ({
			process: p.name,
			entry: entryName(row.id, p.name),
			pid: p.pid ?? 0,
			env: sorted([
				'NODE_ENV=production',
				`PORT=${row.port}`,
				'PATH=/usr/local/bin:/usr/bin:/bin',
				'pm_id=0',
				...Object.entries(appEnv(row)).map(([k, v]) => `${k}=${v}`)
			])
		}));
	const out: RuntimeEnv[] = [];
	for (const name of [...new Set(running.map((p) => p.name))]) {
		const r = await agent.call('pm2.env', { name }, { timeoutMs: 15_000 });
		for (const p of r.processes)
			out.push({ process: name, entry: entryName(row.id, name), pid: p.pid, env: sorted(p.env) });
	}
	return out;
}

/** In the turn of the app: not between the steps of a deploy or a restart (review 2026-12-26). */
export const appAction = (row: Pick<AppRow, 'id'>, action: AppAction): Promise<void> =>
	inAppTurn(row.id, () => actNow(row, action));

async function actNow(row: Pick<AppRow, 'id'>, action: AppAction): Promise<void> {
	const names = (await appProcessList(row)).map((p) => p.name);
	if (names.length === 0) names.push(pm2Name(row.id));
	if (fake()) {
		for (const name of names) {
			if (action === 'delete') fakeProcesses.delete(name);
			else fakeSetProcess(name, action === 'stop' ? 'stopped' : 'online');
		}
		return;
	}
	for (const name of names) await changeProcess(agent, 'pm2.action', { name, action });
	// the saved list is what pm2 brings back after a reboot: a removed process must leave it too
	await agent.call('pm2.save', {}, { timeoutMs: 15_000 });
}

/** Restarts (or stops) what serves the app; jobs that run on a schedule are left alone. */
export const controlServing = (
	row: Pick<AppRow, 'id'>,
	action: 'restart' | 'stop'
): Promise<void> =>
	inAppTurn(row.id, async () => {
		const serving = (await appProcessList(row)).filter((p) => !p.scheduled);
		if (serving.length === 0) throw new Error('the app has no process yet');
		for (const { name } of serving) await changeProcess(agent, 'pm2.action', { name, action });
	});

export async function appLogs(
	row: Pick<AppRow, 'id'>,
	lines = 200,
	processes?: readonly AppProcess[]
): Promise<{ out: string[]; err: string[] }> {
	const names = [...new Set((processes ?? (await appProcessList(row))).map((p) => p.name))];
	if (names.length === 0) names.push(pm2Name(row.id));
	if (fake())
		return {
			out: names.flatMap((n) => [`${n} listening on port 4000`, 'GET / 200 3ms']),
			err: names.some((n) => fakeProcesses.get(n)?.status === 'errored') ? ['Error: boom'] : []
		};
	// colours meant for a terminal would be read as text
	const read = async (name: string) => {
		const r = await agent.call('pm2.logs', { name, lines }, { timeoutMs: 15_000 });
		const plain = (l: string[]) => l.map((x) => stripVTControlCharacters(x));
		return { out: plain(r.out), err: plain(r.err) };
	};
	if (names.length === 1) return read(names[0]);
	// several entries: every line says which process wrote it
	const out: string[] = [];
	const err: string[] = [];
	for (const name of names) {
		const tag = `[${entryName(row.id, name) ?? name}] `;
		const r = await read(name).catch((e: unknown) => {
			// said in its place: lines that are missing are not lines that were never written
			err.push(`${tag}(the log of this process could not be read: ${errMessage(e)})`);
			return null;
		});
		if (!r) continue;
		out.push(...r.out.map((l) => tag + l));
		err.push(...r.err.map((l) => tag + l));
	}
	return { out, err };
}

/** Streams new log lines; returns the stop function. */
export function followAppLogs(
	row: Pick<AppRow, 'id'>,
	onLine: (l: LogLine) => void,
	onEnd?: (end: FollowEnd) => void
): () => void {
	const name = pm2Name(row.id);
	if (fake()) {
		let n = 0;
		const t = setInterval(() => {
			n++;
			onLine({ stream: 'out', line: `tick ${n}`, at: new Date().toISOString() });
		}, 500);
		return () => clearInterval(t);
	}
	return followOp(
		'pm2.follow',
		{ name },
		(event, data) => {
			if (event !== 'log') return;
			const l = (data ?? {}) as Partial<LogLine & { process: string }>;
			// an app of several processes says which one wrote it, as `appLogs` does
			const entry = l.process ? entryName(row.id, l.process) : null;
			if (typeof l.line === 'string' && typeof l.stream === 'string')
				onLine({
					stream: l.stream,
					line: (entry ? `[${entry}] ` : '') + stripVTControlCharacters(l.line),
					at: l.at ?? new Date().toISOString()
				});
		},
		onEnd
	);
}

export async function flushAppLogs(row: Pick<AppRow, 'id'>): Promise<void> {
	if (fake()) return;
	for (const p of await appProcessList(row))
		await agent.call('pm2.flush', { name: p.name }, { timeoutMs: 15_000 });
}

// ---- runtimes ----------------------------------------------------------------------------------
/** Whether a process's Node file is the one of `version` under runtimes/. */
export const usesRuntime = (interpreter: string | null | undefined, version: string): boolean =>
	typeof interpreter === 'string' &&
	new RegExp(
		`/(?:node-)?${version.replace(/[.+]/g, '\\$&')}(?:-linux-(?:x64|arm64))?/bin/node$`
	).test(interpreter);

/**
 * The pm2 processes that run on `version` now, whatever their apps' records say: an app whose
 * version was changed and that was not started again still runs the old one, and removing it took
 * the app down at its next crash (audit 2026-12-23). Throws when pm2 cannot be asked.
 */
export async function runningOn(version: string): Promise<string[]> {
	return (await allProcesses())
		.filter((p) => usesRuntime(p.interpreter, version))
		.map((p) => p.name)
		.sort();
}

/**
 * The newest release of the same major line for every installed version that has one, kept for the
 * list of versions: nothing on the page asks the download host. Called nightly; a host that does
 * not answer leaves what was known.
 */
export async function noteNewerRuntimes(db: Db = getDb()): Promise<Record<string, string>> {
	const newer: Record<string, string> = {};
	for (const r of await listRuntimes()) {
		const major = /^v(\d+)\./.exec(r.version)?.[1];
		if (!major) continue;
		const { version } = await resolveRuntime(major);
		if (version && version !== r.version && newerThan(version, r.version))
			newer[r.version] = version;
	}
	setSetting('runtime_newer', newer, db);
	return newer;
}
const parts = (v: string): number[] => v.replace(/^v/, '').split('.').map(Number);
const newerThan = (a: string, b: string): boolean => {
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
	return false;
};
/** What the last nightly look found: installed version → the newer one of its line. */
export const newerRuntimes = (db: Db = getDb()): Record<string, string> =>
	getSetting('runtime_newer', db) ?? {};
export async function listRuntimes(): Promise<Runtime[]> {
	if (fake()) return standsFor('runtime.list', { runtimes: [...fakeRuntimes] }).runtimes;
	return (await agent.call('runtime.list', {}, { timeoutMs: 15_000 })).runtimes;
}

export async function resolveRuntime(
	range: string
): Promise<{ version: string | null; lts: string | null }> {
	if (fake()) return standsFor('runtime.resolve', pickNodeRelease(FAKE_DIST, range));
	return agent.call('runtime.resolve', { range }, { timeoutMs: 30_000 });
}

/** Downloads and verifies a Node release as a job (minutes on a slow link). Exclusive. */
export function installRuntime(version: string): Job {
	return startJob(
		RUNTIME_INSTALL_JOB,
		async (emit) => {
			if (fake()) {
				emit(`downloading ${version}`);
				if (!fakeRuntimes.some((r) => r.version === version))
					fakeRuntimes.push({
						version,
						path: `/opt/atc-server/runtimes/${version}`,
						bin: `/opt/atc-server/runtimes/${version}/bin/node`
					});
				emit('verified sha256');
				return { ok: true, version };
			}
			const r = await agent.call(
				'runtime.install',
				{ version },
				{
					timeoutMs: 30 * 60_000,
					onEvent: (event, data) => {
						if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
						else if (event === 'progress') {
							const p = data as { percent?: number; bytes?: number };
							if (p.percent != null) emit(`-- ${p.percent}%`);
						}
					}
				}
			);
			emit(`installed ${r.path}`);
			return r;
		},
		{ exclusive: true }
	);
}

export async function removeRuntime(version: string): Promise<void> {
	if (fake()) {
		const i = fakeRuntimes.findIndex((r) => r.version === version);
		if (i >= 0) fakeRuntimes.splice(i, 1);
		return;
	}
	await agent.call('runtime.remove', { version }, { timeoutMs: 60_000 });
}
