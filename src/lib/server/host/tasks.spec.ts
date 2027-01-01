import { execFileSync, spawnSync } from 'node:child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	fired: [] as string[],
	resolved: [] as string[],
	notified: [] as string[],
	/** What the agent's run log lists (oldest first, like the file). */
	agentRuns: [] as {
		id: string;
		inv: string;
		startedAt: string;
		finishedAt: string;
		result: string;
		code: number | null;
	}[],
	agentCursors: Object.fromEntries<{ file: string; offset: number }>([]),
	sentCursors: [] as Record<string, unknown>[],
	/** Set: the agent does not give the output of a run. */
	outputError: null as string | null,
	/** The task whose run is going. */
	going: null as string | null,
	/** A run of the task ends now. */
	ended(id: string, result: string, code: number | null): void {
		const at = new Date().toISOString();
		state.agentRuns.push({
			id,
			inv: `inv-${state.agentRuns.length}`,
			startedAt: at,
			finishedAt: at,
			result,
			code
		});
	}
}));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: { id?: string; cursors?: Record<string, unknown> }) => {
			if (op === 'tasks.start') return Promise.resolve({});
			if (op === 'tasks.stop') {
				state.going = null;
				state.ended(params.id!, 'signal', null);
				return Promise.resolve({});
			}
			if (op !== 'tasks.runs')
				return state.outputError
					? Promise.reject(new Error(state.outputError))
					: Promise.resolve({ output: 'said hello' });
			state.sentCursors.push(params.cursors ?? {});
			return Promise.resolve({
				runs: state.agentRuns,
				cursors: state.agentCursors,
				active: state.going ? [state.going] : []
			});
		}
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: (kind: string, key: string) => state.fired.push(`${kind} ${key}`),
	resolve: (kind: string, key: string) => state.resolved.push(`${kind} ${key}`),
	notify: (kind: string, input: { key: string }) => state.notified.push(`${kind} ${input.key}`)
}));

import { TASK_PRESETS, taskPresetFor } from '#lib/tasks.js';
import {
	collectRuns,
	waitForRun,
	RUNS_KEPT,
	startTask,
	stopTask,
	taskRunning,
	unrecorded,
	taskRuns
} from '#lib/server/host/task-runs.js';
import {
	createTask,
	cronToCalendars,
	pieces,
	syncAppTasks,
	syncTasks,
	taskProblem
} from '#lib/server/host/tasks.js';
import { entryCommand } from '#lib/server/host/crontab.js';
import { createApp, updateApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { nextRuns } from './task-actions.js';
import { testDb } from '#lib/server/db/db-testing.js';

const input = {
	name: 'Nightly report',
	command: 'echo hi',
	appId: '',
	user: 'alice',
	cwd: '/home/alice',
	schedule: '0 3 * * *',
	timeoutMin: 60,
	persistent: 'off' as const,
	notify: 'fail' as const
};

beforeEach(() => {
	state.db = testDb();
	Object.assign(state, { agentRuns: [], agentCursors: {}, going: null });
	for (const l of [state.fired, state.resolved, state.notified]) l.length = 0;
});

/** The tool of systemd: not there on a Mac or in a small container. */
const hasSystemdAnalyze = () => spawnSync('systemd-analyze', ['--version']).status === 0;

describe('cron to systemd calendars', () => {
	it('keeps the meaning of common schedules', () => {
		expect(cronToCalendars('*/5 * * * *')).toEqual([
			'*-*-* *:0,5,10,15,20,25,30,35,40,45,50,55:00'
		]);
		expect(cronToCalendars('0 3 * * *')).toEqual(['*-*-* 3:0:00']);
		expect(cronToCalendars('30 2 * * 1-5')).toEqual(['Mon..Fri *-*-* 2:30:00']);
		expect(cronToCalendars('0 0 1 */3 *')).toEqual(['*-1,4,7,10-1 0:0:00']);
		expect(cronToCalendars('0 9-17 * * 0,6')).toEqual(['Sat,Sun *-*-* 9..17:0:00']);
		expect(cronToCalendars('0 0 * * 7')).toEqual(['Sun *-*-* 0:0:00']);
		expect(cronToCalendars('0 3 * * 0-2')).toEqual(['Mon,Tue,Sun *-*-* 3:0:00']);
		expect(cronToCalendars('0 3 * * 5-7')).toEqual(['Fri..Sun *-*-* 3:0:00']);
		expect(cronToCalendars('0 3 15 * 0-6')).toEqual(['*-*-* 3:0:00', '*-*-15 3:0:00']);
	});

	it('turns "either day" into two calendars, as cron means it', () => {
		expect(cronToCalendars('0 4 1 * 1')).toEqual(['Mon *-*-* 4:0:00', '*-*-1 4:0:00']);
		// regression: a step counts as a star, both fields must match
		expect(cronToCalendars('0 4 1-7 * */2')).toEqual(['Tue,Thu,Sat,Sun *-*-1..7 4:0:00']);
		expect(cronToCalendars('0 4 */10 * 1')).toEqual(['Mon *-*-1,11,21,31 4:0:00']);
	});

	it.skipIf(!hasSystemdAnalyze())('systemd reads every calendar', () => {
		const cals = [
			'*/5 * * * *',
			'30 2 * * 1-5',
			'0 0 1 */3 *',
			'0 9-17 * * 0,6',
			'0 4 1 * 1',
			'0 4 */10 * 1',
			'15 */2 1-7 * *',
			// regression: refused, and the task was not saved
			'0 3 * * 0-2',
			'0 3 * * 5-7',
			'0 3 15 * 0-6',
			'0 3 * * 0-6'
		].flatMap(cronToCalendars);
		const said = spawnSync('systemd-analyze', ['calendar', ...cals], { encoding: 'utf8' });
		expect(said.stderr).toBe('');
		expect(said.status).toBe(0);
	});

	it('a new task starts on a ready-made schedule, never on "custom"', () => {
		expect(taskPresetFor(TASK_PRESETS.daily)).toBe('daily');
		expect(taskPresetFor('1 2 3 4 5')).toBe('custom');
		expect(nextRuns('0 3 * * *', 5, new Date('2026-12-19T12:00:00'))).toHaveLength(5);
		expect(nextRuns('nope')).toEqual([]);
	});
});

describe('a crontab line moved to the panel', () => {
	it('sets the variables of its crontab first', () => {
		const command = entryCommand({ command: 'echo "$A|$B"', env: { A: "it's", B: 'x y' } });
		expect(execFileSync('bash', ['-c', command], { encoding: 'utf8' })).toBe("it's|x y\n");
		expect(entryCommand({ command: 'true', env: {} })).toBe('true');
	});
});

/** "Run now" of a task that ends at once: `exit N` in its command is its code. */
async function ranOnce(t: Awaited<ReturnType<typeof createTask>>): Promise<void> {
	await startTask(t);
	const code = Number(/exit (\d+)/.exec(t.command)?.[1] ?? 0);
	state.ended(t.id, code ? 'exit-code' : 'success', code);
	await collectRuns();
}

describe('task runs', () => {
	it('keeps the last runs and tells about failures until one succeeds', async () => {
		const ok = createTask(input);
		for (let i = 0; i < RUNS_KEPT + 5; i++) await ranOnce(ok);
		expect(taskRuns(ok.id)).toHaveLength(RUNS_KEPT);
		expect(state.resolved).toContain(`task.failed ${ok.id}`);

		const bad = createTask({ ...input, name: 'Broken', command: 'exit 3' });
		await ranOnce(bad);
		expect(state.fired).toEqual([`task.failed ${bad.id}`]);
		expect(taskRuns(bad.id)[0]).toMatchObject({ ok: false, result: 'exit-code', code: 3 });
	});

	it('announces every run only when asked', async () => {
		const loud = createTask({ ...input, name: 'Loud', notify: 'always' });
		await ranOnce(loud);
		expect(state.notified).toEqual([`task.done ${loud.id}`]);
		const quiet = createTask({ ...input, name: 'Quiet', notify: 'never', command: 'exit 2' });
		await ranOnce(quiet);
		expect(state.fired).toEqual([]);
	});

	// regression: the agent's log keeps more runs than the history; a run the history
	// had already let go was taken again as new, and announced again, every minute
	it('never takes again a run it recorded, even after the history let it go', async () => {
		const loud = createTask({ ...input, name: 'Loud', notify: 'always' });
		const run = (i: number) => {
			const at = new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString();
			return {
				id: loud.id,
				inv: `inv${i}`,
				startedAt: at,
				finishedAt: at,
				result: 'success',
				code: 0
			};
		};
		state.agentRuns = Array.from({ length: RUNS_KEPT + 10 }, (_, i) => run(i));
		expect(await collectRuns()).toBe(RUNS_KEPT + 10);
		expect(taskRuns(loud.id)).toHaveLength(RUNS_KEPT);
		expect(state.notified).toHaveLength(RUNS_KEPT + 10);
		// the next minutes: nothing new, nothing announced again
		expect(await collectRuns()).toBe(0);
		expect(await collectRuns()).toBe(0);
		expect(state.notified).toHaveLength(RUNS_KEPT + 10);
		// a new run is taken
		state.agentRuns.push(run(RUNS_KEPT + 10));
		expect(await collectRuns()).toBe(1);
		expect(state.notified).toHaveLength(RUNS_KEPT + 11);
	});

	// regression: one failed read stored the run for good with no output; the run was never
	// looked at again and its failure was announced without a reason
	it('does not record a run whose output did not come, and reads it again at the next look', async () => {
		const t = createTask({ ...input, name: 'Output' });
		const at = '2026-12-02T00:00:00.000Z';
		state.agentRuns = [
			{ id: t.id, inv: 'inv-out', startedAt: at, finishedAt: at, result: 'failed', code: 1 }
		];
		state.agentCursors = { [t.id]: { file: '1:1', offset: 10 } };
		state.sentCursors = [];
		state.outputError = 'timeout';
		await expect(collectRuns()).rejects.toThrow('timeout');
		expect(taskRuns(t.id)).toHaveLength(0);
		state.outputError = null;
		expect(await collectRuns()).toBe(1);
		// the cursor did not move while the output was missing
		expect(state.sentCursors.at(-1)).toEqual(state.sentCursors.at(0));
		expect(taskRuns(t.id)[0]?.output).toBe('said hello');
	});

	it('records the run with the reason once its output failed to come three times', async () => {
		const t = createTask({ ...input, name: 'Lost output' });
		const at = '2026-12-03T00:00:00.000Z';
		state.agentRuns = [
			{ id: t.id, inv: 'inv-lost', startedAt: at, finishedAt: at, result: 'success', code: 0 }
		];
		state.outputError = 'log file gone';
		try {
			await expect(collectRuns()).rejects.toThrow();
			await expect(collectRuns()).rejects.toThrow();
			expect(await collectRuns()).toBe(1);
		} finally {
			state.outputError = null;
		}
		expect(taskRuns(t.id)[0]?.output).toContain('could not be read: log file gone');
	});

	it('asks the agent only for what its run logs gained since the last look', async () => {
		const t = createTask({ ...input, name: 'Cursor' });
		state.agentRuns = [];
		state.sentCursors = [];
		state.agentCursors = { [t.id]: { file: '1:42', offset: 300 } };
		await collectRuns();
		state.agentCursors = { [t.id]: { file: '1:42', offset: 420 } };
		await collectRuns();
		expect(state.sentCursors).toEqual([{}, { [t.id]: { file: '1:42', offset: 300 } }]);
	});

	// regression: "run now" said the task ran, but its run reached the history only at
	// the next minute's look
	it('waits for the run a "run now" started and finds it at once when it ends', async () => {
		const t = createTask({ ...input, name: 'Quick' });
		state.agentRuns = [];
		state.agentCursors = {};
		const since = new Date().toISOString();
		// the run ends during the second look
		let looks = 0;
		const finish = setInterval(() => {
			if (++looks === 2)
				state.agentRuns.push({
					id: t.id,
					inv: 'quick1',
					startedAt: new Date().toISOString(),
					finishedAt: new Date().toISOString(),
					result: 'exit-code',
					code: 3
				});
		}, 15);
		const r = await waitForRun(t.id, since, undefined, { timeoutMs: 2000, stepMs: 20 });
		clearInterval(finish);
		expect(r).toMatchObject({ ok: false, code: 3 });
		// a task still running after the wait: null, the page says it started
		const slow = createTask({ ...input, name: 'Slow' });
		expect(
			await waitForRun(slow.id, new Date().toISOString(), undefined, { timeoutMs: 60, stepMs: 20 })
		).toBeNull();
	});

	it('gives each task its own id', () => {
		expect(createTask(input).id).toBe('nightly-report');
		expect(createTask(input).id).toBe('nightly-report-2');
	});
});

describe('task list', () => {
	// regression: the list read every run of every task, output included, to show the
	// newest one of each
	it('reads only the newest run of each task, without its output', async () => {
		const { lastRuns } = await import('./task-runs.js');
		const a = createTask(input);
		const b = createTask({ ...input, name: 'Other', command: 'exit 4' });
		for (let i = 0; i < 5; i++) await ranOnce(a);
		await ranOnce(b);
		const last = lastRuns();
		expect([...last.keys()].sort()).toEqual([a.id, b.id].sort());
		expect(last.get(b.id)).toMatchObject({ ok: false, result: 'exit-code' });
		expect(Object.keys(last.get(a.id)!)).not.toContain('output');
	});
});

describe('what the agent is given to write', () => {
	type Sent = { tasks: { id: string; env: Record<string, string> }[] };
	const agentOf = (problems: { id: string; error: string }[] = []) => {
		const sent: Sent[] = [];
		const call = ((_op: string, params: Sent) => {
			sent.push(params);
			return Promise.resolve({ problems });
		}) as never;
		return { sent, deps: { call } };
	};
	const shop = () =>
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				nodeVersion: 'v22.11.0',
				env: { TOKEN: 'one' }
			}),
			state.db!
		);

	// regression: a task of an app ran with the PATH of systemd: `node` and `npm` were the
	// system's, or were not found
	it('gives a task of an app the Node, the PATH, the port and the variables of the app', async () => {
		const row = shop();
		const t = createTask({ ...input, appId: row.id, user: row.user, cwd: `${row.dir}/current` });
		const { sent, deps } = agentOf();
		await syncTasks(state.db!, [], deps);
		const env = sent[0].tasks.find((x) => x.id === t.id)!.env;
		const path = env.PATH.split(':');
		expect(path[0]).toBe(`${row.dir}/current/node_modules/.bin`);
		expect(path[1]).toMatch(/\/node-v22\.11\.0-linux-(arm64|x64)\/bin$/);
		expect(path).toContain('/usr/bin');
		expect(env).toMatchObject({ PORT: String(row.port), NODE_ENV: row.nodeEnv, TOKEN: 'one' });
	});

	// regression: the list of a slow sync was read before a task was added; the agent removes the timer
	// of every task that is not on the list, and the new one never ran
	it('reads the tasks once its turn has come, so a new one keeps its timer', async () => {
		createTask(input);
		const lists: string[][] = [];
		let go: () => void = () => undefined;
		const call = ((_op: string, p: { keep: string[] }) => {
			lists.push(p.keep);
			return lists.length === 1
				? new Promise((done) => (go = () => done({ problems: [] })))
				: Promise.resolve({ problems: [] });
		}) as never;
		const first = syncTasks(state.db!, [], { call });
		const second = syncTasks(state.db!, [], { call });
		await new Promise((done) => setImmediate(done));
		// one at a time: the second has not asked, and has not read anything either
		expect(lists).toHaveLength(1);
		const fresh = createTask({ ...input, name: 'Fresh' });
		go();
		await Promise.all([first, second]);
		expect(lists).toHaveLength(2);
		expect(lists[1]).toContain(fresh.id);
	});

	// regression: one task the agent refused kept every other task from being saved
	it('fails only for the task being saved and keeps the reason of the others', async () => {
		const a = createTask(input);
		const b = createTask({ ...input, name: 'Other' });
		const { deps } = agentOf([{ id: a.id, error: 'user alice not found' }]);
		await expect(syncTasks(state.db!, [b.id], deps)).resolves.toHaveLength(1);
		expect(taskProblem(a.id)).toBe('user alice not found');
		expect(taskProblem(b.id)).toBeNull();
		await expect(syncTasks(state.db!, [a.id], deps)).rejects.toThrow('user alice not found');
	});

	// regression: a saved variable reached the tasks of the app only when some task was saved
	it('writes the tasks again when the app they belong to changed, and only then', async () => {
		const calls: Sent[] = [];
		const { agent } = await import('#lib/server/agent/client.js');
		const before = agent.call.bind(agent);
		agent.call = ((op: string, params: Sent) => {
			if (op === 'tasks.sync') calls.push(params);
			return Promise.resolve({ problems: [] });
		}) as never;
		try {
			const row = shop();
			await syncAppTasks(row.id, state.db!);
			expect(calls).toHaveLength(0);
			const t = createTask({ ...input, appId: row.id, user: row.user, cwd: row.dir });
			updateApp(
				row.id,
				appInput.parse({ name: 'Shop', source: { kind: 'archive' }, env: { TOKEN: 'two' } }),
				state.db!
			);
			await syncAppTasks(row.id, state.db!);
			expect(calls[0].tasks.find((x) => x.id === t.id)!.env.TOKEN).toBe('two');
		} finally {
			agent.call = before;
		}
	});
});

describe('tasks too many for one call', () => {
	// regression: every change sent all tasks with all variables in one frame; above 1 MiB
	// no task could be saved any more
	it('sends all tasks in pieces and a changed task alone, always with the list of all', async () => {
		expect(pieces(['aa', 'bb', 'cc'], 9)).toEqual([['aa', 'bb'], ['cc']]);
		expect(pieces(['a-long-one'], 4)).toEqual([['a-long-one']]);
		const row = createApp(
			appInput.parse({
				name: 'Big',
				source: { kind: 'archive' },
				env: Object.fromEntries(
					Array.from({ length: 8 }, (_, i) => [`BLOB_${i}`, 'x'.repeat(8000)])
				)
			}),
			state.db!
		);
		const ids: string[] = [];
		for (let i = 0; i < 25; i++)
			ids.push(
				createTask({ ...input, name: `T${i}`, appId: row.id, user: row.user, cwd: row.dir }).id
			);
		const sent: { tasks: { id: string }[]; keep: string[] }[] = [];
		const call = ((_op: string, params: (typeof sent)[number]) => {
			expect(Buffer.byteLength(JSON.stringify(params))).toBeLessThan(1024 * 1024);
			sent.push(params);
			return Promise.resolve({ problems: [] });
		}) as never;
		await syncTasks(state.db!, [], { call });
		expect(sent.length).toBeGreaterThan(1);
		expect(sent.flatMap((s) => s.tasks.map((t) => t.id)).sort()).toEqual([...ids].sort());
		for (const s of sent) expect([...s.keep].sort()).toEqual([...ids].sort());
		sent.length = 0;
		await syncTasks(state.db!, [ids[3]], { call });
		expect(sent).toHaveLength(1);
		expect(sent[0].tasks.map((t) => t.id)).toEqual([ids[3]]);
		expect(sent[0].keep).toHaveLength(25);
	});
});

describe('a run that is going, and a run that left no record', () => {
	it('ends a run and writes how it ended', async () => {
		const t = createTask({ ...input, command: 'sleep 600' });
		state.going = t.id;
		await startTask(t);
		expect(taskRunning(t.id)).toBe(true);
		expect(taskRuns(t.id)).toHaveLength(0);
		await stopTask(t);
		expect(taskRunning(t.id)).toBe(false);
		expect(taskRuns(t.id)[0]).toMatchObject({ ok: false, result: 'signal' });
	});

	// regression: with a full disk the task did not start and nothing said so
	it('says once that a timer fired and no run was recorded', () => {
		const t = createTask(input);
		const now = Date.parse(t.updatedAt) + 3_600_000;
		const fired = new Date(now - 10 * 60_000).toISOString();
		// still within the time a run needs to leave its record, or still going
		expect(unrecorded(t, new Date(now - 60_000).toISOString(), false, state.db!, now)).toBe(false);
		expect(unrecorded(t, fired, true, state.db!, now)).toBe(false);
		expect(unrecorded(t, fired, false, state.db!, now)).toBe(true);
		expect(state.fired).toEqual([`task.failed ${t.id}`]);
		expect(unrecorded(t, fired, false, state.db!, now)).toBe(false);
		// kept in the history too, with what systemd knew of it
		expect(taskRuns(t.id)[0]).toMatchObject({ ok: false, result: 'unrecorded', startedAt: fired });
		// a trigger from before the task was last saved says nothing
		const old = new Date(Date.parse(t.updatedAt) - 3_600_000).toISOString();
		expect(unrecorded(t, old, false, state.db!, now)).toBe(false);
	});

	it('keeps the gap in the history of a task that notifies nobody, with the result of the unit', () => {
		const t = createTask({ ...input, notify: 'never' });
		const now = Date.parse(t.updatedAt) + 3_600_000;
		const fired = new Date(now - 10 * 60_000).toISOString();
		expect(unrecorded(t, fired, false, state.db!, now, 'exit-code')).toBe(true);
		expect(taskRuns(t.id)[0]?.output).toContain('systemd says of the last run: exit-code');
		expect(state.fired).toEqual([]);
	});

	it('does not report a time whose run is in the history', async () => {
		const t = createTask(input);
		await ranOnce(t);
		const run = taskRuns(t.id)[0];
		const now = Date.parse(run.startedAt!) + 10 * 60_000;
		expect(unrecorded(t, run.startedAt!, false, state.db!, now)).toBe(false);
		expect(state.fired).toEqual([]);
	});
});
