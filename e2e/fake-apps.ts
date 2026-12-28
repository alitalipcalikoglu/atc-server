// TEST ONLY: the pm2 processes, the Node and PHP versions and the scheduled tasks of the stand-in for the
// agent (e2e/fake-agent.ts). They keep what they were given and refuse what the agent refuses, with
// its codes: agent/src/ops/host-contract.test.ts sends the same steps to both.
import { randomUUID } from 'node:crypto';
import type { OpResult } from '../src/lib/shared/agent/ops.ts';
import { pickNodeRelease, type NodeRelease } from '../src/lib/shared/node-range.ts';
import { refuse, str } from './fake-host.ts';

type Say = (event: string, data: unknown) => void;
type Params = Record<string, unknown>;

// ---- Node versions -----------------------------------------------------------------------------
const now = new Date().toISOString();
// what nodejs.org lists, pre-release and lines past their end included
const DIST: NodeRelease[] = [
	{ version: 'v27.0.0-alpha.0.4.0', lts: false, date: now },
	{ version: 'v26.15.0', lts: false, date: now },
	// v16.11.0 … v25.11.0: even lines are LTS; 22 and up still get releases
	...Array.from({ length: 10 }, (_, i): NodeRelease => {
		const major = 25 - i;
		return {
			version: `v${major}.11.0`,
			lts: major % 2 === 0 ? `lts-${major}` : false,
			date: major >= 22 ? now : '2025-03-01'
		};
	})
];
const runtimeOf = (version: string) => {
	const path = `/opt/atc-server/runtimes/${version}`;
	return { version, path, bin: `${path}/bin/node` };
};
const runtimes = new Map([['v26.15.0', runtimeOf('v26.15.0')]]);

/** The PHP versions installed, by their release. */
const phps = new Map<string, string>();

// ---- processes ---------------------------------------------------------------------------------
type Proc = OpResult<'pm2.list'>['processes'][number];
const pm2 = new Map<string, { proc: Proc; env: Record<string, string> }>();

const stateOf = (status: string) => ({
	status,
	pid: status === 'online' ? 4242 : null,
	uptimeMs: status === 'online' ? 3_600_000 : null
});
function start(p: Params): Proc {
	const name = str(p.name);
	const logs = str(p.logDir);
	const proc: Proc = {
		name,
		pmId: 0,
		...stateOf('online'),
		restarts: 0,
		unstableRestarts: 0,
		cpuPct: 0.4,
		memoryBytes: 61_000_000,
		execMode: str(p.execMode) || 'fork',
		instances: Number(p.instances ?? 1),
		cwd: str(p.cwd) || null,
		script: str(p.script) || null,
		user: str(p.user) || name,
		interpreter: str(p.interpreter) || runtimeOf('v26.15.0').bin,
		outLog: logs ? `${logs}/out.log` : null,
		errLog: logs ? `${logs}/err.log` : null,
		version: '1.0.0',
		scheduled: p.autorestart === false
	};
	pm2.set(name, { proc, env: (p.env ?? {}) as Record<string, string> });
	return proc;
}
const processes = (name: string) =>
	[...pm2.values()].flatMap(({ proc }) => (proc.name === name ? [proc] : []));

// ---- scheduled tasks ---------------------------------------------------------------------------
type Run = OpResult<'tasks.runs'>['runs'][number];
/** The script of each task, as the panel handed it over. */
const scripts = new Map<string, string>();
const going = new Map<string, string>();
const runs: Run[] = [];
const outputs = new Map<string, string>();

function ended(id: string, startedAt: string, result: string, code: number | null, output: string) {
	const inv = randomUUID().replaceAll('-', '');
	outputs.set(inv, output);
	runs.push({ id, inv, startedAt, finishedAt: new Date().toISOString(), result, code });
}
/** A script that sleeps is still going when the page comes back; `exit N` ends with that code. */
function run(id: string): void {
	const script = scripts.get(id) ?? refuse('not_found', `no task ${id}`);
	const at = new Date().toISOString();
	if (/\bsleep\b/.test(script)) return void going.set(id, at);
	const code = Number(/\bexit ([1-9]\d*)/.exec(script)?.[1] ?? 0);
	ended(id, at, code ? 'exit-code' : 'success', code, code ? 'fake run failed' : 'fake run output');
}

/** Hand-written crontab lines: one per test project. */
const crontab: OpResult<'tasks.crontabs'>['entries'] = ['desktop', 'phone'].map((p, i) => ({
	file: '/var/spool/cron/crontabs/root',
	line: i + 2,
	text: `*/10 * * * * /usr/local/bin/sync-${p}`,
	user: 'root',
	schedule: '*/10 * * * *',
	command: `/usr/local/bin/sync-${p}`,
	env: { SYNC_TARGET: 'nas one' }
}));

/** The operations answered here; null for any other. */
export function handleApps(op: string, p: Params, say: Say): Record<string, unknown> | null {
	const name = str(p.name);
	const id = str(p.id);
	switch (op) {
		case 'pm2.start':
			return { ok: true, processes: [start(p)] };
		case 'pm2.describe':
			return { processes: processes(name) };
		case 'pm2.list':
			return { processes: [...pm2.values()].map((x) => x.proc) };
		case 'pm2.env':
			return {
				processes: processes(name).flatMap(({ pid, pmId }) =>
					pid === null
						? []
						: [
								{
									pmId,
									pid,
									env: Object.entries({
										...pm2.get(name)!.env,
										PATH: '/usr/local/bin:/usr/bin:/bin',
										pm_id: '0'
									}).map(([k, v]) => `${k}=${v}`)
								}
							]
				)
			};
		case 'pm2.action': {
			const { proc } = pm2.get(name) ?? refuse('not_found', 'pm2: process or namespace not found');
			if (p.action === 'delete') pm2.delete(name);
			else Object.assign(proc, stateOf(p.action === 'stop' ? 'stopped' : 'online'));
			return { ok: true, processes: processes(name) };
		}
		case 'pm2.save':
		case 'pm2.flush':
			return { ok: true };
		case 'pm2.logs':
			return { out: [`${name} listening on port 4000`, 'GET / 200 3ms'], err: [] };
		case 'runtime.list':
			return { runtimes: [...runtimes.values()] };
		case 'runtime.resolve':
			return pickNodeRelease(DIST, str(p.range));
		case 'runtime.install': {
			const made = runtimeOf(str(p.version));
			say('log', { line: `downloading ${made.version}` });
			runtimes.set(made.version, made);
			say('log', { line: 'verified sha256' });
			return { ok: true, path: made.path, bin: made.bin };
		}
		case 'runtime.remove':
			runtimes.delete(str(p.version));
			return { ok: true };
		case 'php.list':
			return { versions: [...phps].map(([version, release]) => ({ version, release })) };
		case 'php.install': {
			const release = `${str(p.version)}.7`;
			say('log', { line: `Setting up php${str(p.version)}-fpm (${release})` });
			phps.set(str(p.version), release);
			return { ok: true, release };
		}
		case 'php.remove':
			phps.delete(str(p.version));
			return { ok: true };
		case 'tasks.sync': {
			const tasks = p.tasks as { id: string; script: string }[];
			const keep = new Set([
				...((p.keep as string[] | undefined) ?? []),
				...tasks.map((t) => t.id)
			]);
			for (const t of scripts.keys()) if (!keep.has(t)) scripts.delete(t);
			for (const t of tasks) scripts.set(t.id, t.script);
			return { problems: [] };
		}
		case 'tasks.runs': {
			const ids = new Set(p.ids as string[]);
			return {
				cursors: {},
				active: [...going.keys()].filter((t) => ids.has(t)),
				triggers: {},
				results: {},
				runs: runs.filter((r) => ids.has(r.id))
			};
		}
		case 'tasks.output':
			return { output: outputs.get(str(p.inv)) ?? '' };
		case 'tasks.start':
			run(id);
			return {};
		case 'tasks.stop': {
			const at = going.get(id);
			if (at) ended(id, at, 'signal', null, 'fake run stopped');
			going.delete(id);
			return {};
		}
		case 'tasks.crontabs':
			return { entries: crontab };
		case 'tasks.crontabDisable': {
			const i = crontab.findIndex(
				(x) => x.file === p.file && x.line === p.line && x.text === p.text
			);
			if (i < 0) refuse('conflict', 'the line changed');
			crontab.splice(i, 1);
			return { ok: true };
		}
		default:
			return null;
	}
}
