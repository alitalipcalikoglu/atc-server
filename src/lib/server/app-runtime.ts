// Runtime side of hosted apps: the pm2 process behind an app, its logs and the Node runtimes the
// agent keeps under /opt/atc-server/runtimes. Under ATC_E2E_FAKE_STATS=1 everything is an
// in-memory fake so the UI can be exercised without pm2.
import type { ProcessSummary } from '#lib/apps.js';
import { agent } from '#lib/server/agent/client.js';
import { streamOp } from '#lib/server/agent/stream.js';
import { pm2Name, type AppRow } from '#lib/server/apps.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type AppProcess = OpResult<'pm2.describe'>['processes'][number];
export type AppAction = 'restart' | 'reload' | 'stop' | 'delete';
export type LogLine = { stream: 'out' | 'err' | 'event'; line: string; at: string };
export type Runtime = OpResult<'runtime.list'>['runtimes'][number];
export const RUNTIME_INSTALL_JOB = 'runtime.install';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

// ---- fake state --------------------------------------------------------------------------------
const fakeProcesses = new Map<string, AppProcess>();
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
		cwd: `/srv/apps/${name.replace(/^app-/, '')}/current`,
		script: 'server.js',
		user: name,
		interpreter: fakeRuntimes[0].bin,
		outLog: `/srv/apps/${name.replace(/^app-/, '')}/logs/out.log`,
		errLog: `/srv/apps/${name.replace(/^app-/, '')}/logs/err.log`
	} as AppProcess;
}

/** Test seam: the E2E fake marks an app as started (what a deploy would do). */
export function fakeSetProcess(name: string, status: string | null): void {
	if (status === null) fakeProcesses.delete(name);
	else fakeProcesses.set(name, fakeProcessFor(name, status));
}

// ---- process -----------------------------------------------------------------------------------
export async function appProcess(row: Pick<AppRow, 'id'>): Promise<AppProcess | null> {
	const name = pm2Name(row.id);
	if (fake()) return fakeProcesses.get(name) ?? null;
	const r = await agent.call('pm2.describe', { name }, { timeoutMs: 15_000 });
	return r.processes[0] ?? null;
}

export async function appProcesses(): Promise<Map<string, AppProcess>> {
	if (fake()) return new Map(fakeProcesses);
	const r = await agent.call('pm2.list', {}, { timeoutMs: 15_000 });
	return new Map(r.processes.map((p) => [p.name, p]));
}

export async function appAction(row: Pick<AppRow, 'id'>, action: AppAction): Promise<void> {
	const name = pm2Name(row.id);
	if (fake()) {
		if (action === 'delete') fakeProcesses.delete(name);
		else fakeSetProcess(name, action === 'stop' ? 'stopped' : 'online');
		return;
	}
	await agent.call('pm2.action', { name, action }, { timeoutMs: 60_000 });
	if (action !== 'delete') await agent.call('pm2.save', {}, { timeoutMs: 15_000 });
}

export async function appLogs(
	row: Pick<AppRow, 'id'>,
	lines = 200
): Promise<{ out: string[]; err: string[] }> {
	const name = pm2Name(row.id);
	if (fake())
		return {
			out: [`${name} listening on port 4000`, 'GET / 200 3ms'],
			err: fakeProcesses.get(name)?.status === 'errored' ? ['Error: boom'] : []
		};
	return agent.call('pm2.logs', { name, lines }, { timeoutMs: 15_000 });
}

/** Streams new log lines; returns the stop function. */
export function followAppLogs(row: Pick<AppRow, 'id'>, onLine: (l: LogLine) => void): () => void {
	const name = pm2Name(row.id);
	if (fake()) {
		let n = 0;
		const t = setInterval(() => {
			n++;
			onLine({ stream: 'out', line: `tick ${n}`, at: new Date().toISOString() });
		}, 500);
		return () => clearInterval(t);
	}
	const stream = streamOp('pm2.follow', { name }, (event, data) => {
		if (event !== 'log') return;
		const l = (data ?? {}) as Partial<LogLine>;
		if (typeof l.line === 'string' && typeof l.stream === 'string')
			onLine({ stream: l.stream, line: l.line, at: l.at ?? new Date().toISOString() });
	});
	return stream.close;
}

export async function flushAppLogs(row: Pick<AppRow, 'id'>): Promise<void> {
	if (fake()) return;
	await agent.call('pm2.flush', { name: pm2Name(row.id) }, { timeoutMs: 15_000 });
}

// ---- runtimes ----------------------------------------------------------------------------------
export async function listRuntimes(): Promise<Runtime[]> {
	if (fake()) return [...fakeRuntimes];
	return (await agent.call('runtime.list', {}, { timeoutMs: 15_000 })).runtimes;
}

export async function resolveRuntime(
	range: string
): Promise<{ version: string | null; lts: string | null }> {
	if (fake()) {
		const major = /^v?(\d+)/.exec(range)?.[1];
		return { version: major ? `v${major}.11.0` : 'v26.15.0', lts: 'v24.11.0' };
	}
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
