// Scheduled tasks: commands the server runs on a cron schedule. The panel keeps them in its database
// and hands the whole list to the agent (`tasks.sync`), which writes one systemd service and timer
// per task, so a task runs even while the panel is stopped. Each minute the panel collects the
// finished runs with their output and notifies about failures.
import { errText } from '#lib/server/platform/error-text.js';
import { appTaskEnv } from '#lib/server/apps/app-scripts.js';
import { fake } from '#lib/server/fake.js';
import { say } from '#lib/server/notify/text.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { and, desc, eq, gte, inArray, lt, notInArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { standsFor } from '#lib/server/agent/checked.js';
import { agent } from '#lib/server/agent/client.js';
import { parseCron, type Cron, type CronField } from '#lib/server/platform/cron.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, task, taskRun } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/server/platform/error-text.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { unixName } from '#lib/shared/agent/ops/schemas.js';
import { shellQuote } from '#lib/shared/shell-quote.js';
import { slugify } from '#lib/server/apps/slug.js';
import { TASK_NOTIFY } from '#lib/tasks.js';

export type TaskRow = typeof task.$inferSelect;
export type TaskRunRow = typeof taskRun.$inferSelect;

/** Runs kept per task. */
export const RUNS_KEPT = 50;

// ---- cron → systemd calendar ---------------------------------------------------------------------

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A set as systemd writes it: `*` when full, else values and `a..b` runs. */
function list(set: CronField, min: number, max: number, name = (v: number) => String(v)): string {
	const values = [...set].sort((a, b) => a - b);
	if (values.length === max - min + 1) return '*';
	const parts: string[] = [];
	for (let i = 0; i < values.length;) {
		let j = i;
		while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
		parts.push(
			j - i >= 2
				? `${name(values[i])}..${name(values[j])}`
				: values
						.slice(i, j + 1)
						.map(name)
						.join(',')
		);
		i = j + 1;
	}
	return parts.join(',');
}

/**
 * The OnCalendar= lines of a cron expression. Cron runs when either day field matches if neither
 * starts with a star; systemd needs both to match, so that case becomes two lines.
 */
export function cronToCalendars(expr: string): string[] {
	const c: Cron = parseCron(expr);
	const time = `${list(c.hour, 0, 23)}:${list(c.minute, 0, 59)}:00`;
	const month = list(c.month, 1, 12);
	const days = new Set([...c.dow].filter((d) => d < 7));
	const dow = list(days, 0, 6, (d) => DAYS[d]);
	const dom = list(c.dom, 1, 31);
	const withDow = `${dow} *-${month}-* ${time}`;
	const withDom = `*-${month}-${dom} ${time}`;
	if (!c.domAny && !c.dowAny) return [withDow, withDom];
	// a field that starts with a star: both must match, as systemd itself has it
	return [`${dow === '*' ? '' : `${dow} `}*-${month}-${dom} ${time}`];
}

// ---- rows ------------------------------------------------------------------------------------------

export const taskInput = z.object({
	name: z.string().trim().min(1).max(100),
	command: z
		.string()
		.max(32_000)
		.transform((s) => s.replace(/\r\n/g, '\n').trim())
		.pipe(z.string().min(1)),
	appId: z.string().max(64).default(''),
	user: unixName,
	cwd: z
		.string()
		.trim()
		.regex(/^\/[^\0\n]*$/)
		.max(500),
	schedule: z.string().trim().max(200),
	timeoutMin: z.coerce.number().int().min(1).max(1440),
	persistent: z.enum(['on', 'off']).default('off'),
	notify: z.enum(TASK_NOTIFY)
});
export type TaskInput = z.infer<typeof taskInput>;

export const listTasks = (db: Db = getDb()): TaskRow[] =>
	db.select().from(task).orderBy(task.name).all();
export const getTask = (id: string, db: Db = getDb()): TaskRow | undefined =>
	db.select().from(task).where(eq(task.id, id)).get();

function freeId(name: string, db: Db): string {
	const base = (slugify(name) || 'task').slice(0, 50);
	for (let i = 1; ; i++) {
		const id = i === 1 ? base : `${base}-${i}`;
		if (!getTask(id, db)) return id;
	}
}

const values = (input: TaskInput) => ({
	name: input.name,
	command: input.command,
	appId: input.appId || null,
	user: input.user,
	cwd: input.cwd,
	schedule: input.schedule.replace(/\s+/g, ' '),
	timeoutMin: input.timeoutMin,
	persistent: input.persistent === 'on',
	notify: input.notify
});

export function createTask(input: TaskInput, db: Db = getDb()): TaskRow {
	const now = new Date().toISOString();
	return db
		.insert(task)
		.values({
			id: freeId(input.name, db),
			...values(input),
			enabled: true,
			createdAt: now,
			updatedAt: now
		})
		.returning()
		.get();
}

export function updateTask(id: string, input: TaskInput, db: Db = getDb()): TaskRow {
	return db
		.update(task)
		.set({ ...values(input), updatedAt: new Date().toISOString() })
		.where(eq(task.id, id))
		.returning()
		.get();
}

export function setTaskEnabled(id: string, enabled: boolean, db: Db = getDb()): void {
	db.update(task)
		.set({ enabled, updatedAt: new Date().toISOString() })
		.where(eq(task.id, id))
		.run();
}

export function deleteTask(id: string, db: Db = getDb()): void {
	db.delete(task).where(eq(task.id, id)).run();
}

/** Puts a row back as it was (or removes a new one) when the agent refused the change. */
export function restoreTask(id: string, previous: TaskRow | undefined, db: Db = getDb()): void {
	if (!previous) return deleteTask(id, db);
	db.insert(task).values(previous).onConflictDoUpdate({ target: task.id, set: previous }).run();
}

// ---- agent -----------------------------------------------------------------------------------------

export class TaskError extends Error {}

export type TaskProblem = { id: string; error: string };
/** What the agent refused at the last write, by task: shown on the task's own row. */
const refused = new Map<string, string>();
export const taskProblem = (id: string): string | null => refused.get(id) ?? null;

/**
 * Writes every task's units. A task the agent refuses is left out and the others are written:
 * the answer lists the refused ones. Only a problem of `changed` (the tasks being saved) throws,
 * so a task whose user was removed does not keep every other task from being saved.
 */
export async function syncTasks(
	db: Db = getDb(),
	changed: readonly string[] = [],
	deps: { call: typeof agent.call } = agent
): Promise<TaskProblem[]> {
	if (fake() && deps === agent) return [];
	const rows = listTasks(db);
	const apps = new Map(
		db
			.select()
			.from(app)
			.all()
			.map((a) => [a.id, a])
	);
	const tasks = rows.map((t) => {
		const owner = t.appId ? apps.get(t.appId) : undefined;
		return {
			id: t.id,
			user: t.user,
			cwd: t.cwd,
			script: t.command,
			env: owner ? appTaskEnv(owner, t.cwd) : {},
			calendars: cronToCalendars(t.schedule),
			timeoutSec: t.timeoutMin * 60,
			persistent: t.persistent,
			enabled: t.enabled
		};
	});
	// a change of some tasks sends those alone; all of them go in pieces: every task carries the
	// variables of its app, and all together did not fit one frame of the agent (audit 2026-12-23)
	const keep = tasks.map((t) => t.id);
	const sending = changed.length ? tasks.filter((t) => changed.includes(t.id)) : tasks;
	const problems: TaskProblem[] = [];
	for (const part of pieces(sending)) {
		const r = await deps.call('tasks.sync', { tasks: part, keep }, { timeoutMs: 120_000 });
		problems.push(...r.problems);
	}
	if (changed.length === 0) refused.clear();
	else for (const id of changed) refused.delete(id);
	for (const id of [...refused.keys()]) if (!keep.includes(id)) refused.delete(id);
	for (const p of problems) refused.set(p.id, p.error);
	// a task that is gone and still scheduled is nobody else's: whoever removed it hears of it
	const own = problems.filter((p) => changed.includes(p.id) || !keep.includes(p.id));
	if (own.length) throw new TaskError(own.map((p) => p.error).join('; '));
	if (problems.length) log.warn({ problems }, 'scheduled tasks the agent did not write');
	return problems;
}

/** Bytes of tasks sent in one call: well below the frame of the agent (1 MiB). */
export const SYNC_PIECE_BYTES = 400 * 1024;
/** Cuts a list into pieces of at most `max` bytes as JSON; a single one always goes, even alone. */
export function pieces<T>(list: readonly T[], max = SYNC_PIECE_BYTES): T[][] {
	const out: T[][] = [[]];
	let size = 0;
	for (const item of list) {
		const n = Buffer.byteLength(JSON.stringify(item));
		if (size + n > max && out[out.length - 1].length > 0) {
			out.push([]);
			size = 0;
		}
		out[out.length - 1].push(item);
		size += n;
	}
	return out;
}

/**
 * After a change of an app that its tasks carry a copy of (variables, Node version, folder,
 * account): the scripts are written again, or a task went on with the old password until some
 * task was saved or the panel started (audit 2026-12-23). Nothing to do for an app without tasks.
 */
export async function syncAppTasks(appId: string, db: Db = getDb()): Promise<void> {
	const ids = listTasks(db)
		.filter((t) => t.appId === appId)
		.map((t) => t.id);
	if (ids.length === 0) return;
	try {
		await syncTasks(db, ids);
	} catch (err) {
		throw err instanceof TaskError ? err : new TaskError(errText(err));
	}
}

const BOOT_RETRY_MS = [3_000, 10_000, 30_000, 60_000];

/** Writes the units when the panel starts: a restored database brings its tasks back. */
export async function syncTasksOnBoot(waits: readonly number[] = BOOT_RETRY_MS): Promise<void> {
	for (const ms of waits) {
		await new Promise((r) => setTimeout(r, ms).unref());
		try {
			await syncTasks();
			return;
		} catch (err) {
			log.warn({ err }, 'scheduled tasks not written at start');
		}
	}
}

/** "Run now": the same unit the timer starts, so the run lands in the history the same way. */
export async function startTask(row: TaskRow, db: Db = getDb()): Promise<void> {
	if (fake()) {
		const now = new Date().toISOString();
		// E2E: a command that sleeps is still going when the page comes back
		if (/\bsleep\b/.test(row.command)) return void activeTasks.add(row.id);
		const failing = /\bexit [1-9]/.test(row.command);
		recordRun(
			row,
			{
				inv: crypto.randomUUID().replace(/-/g, ''),
				startedAt: now,
				finishedAt: now,
				result: failing ? 'exit-code' : 'success',
				code: failing ? 1 : 0
			},
			failing ? 'fake run failed' : 'fake run output',
			db
		);
		return;
	}
	await agent.call('tasks.start', { id: row.id });
	activeTasks.add(row.id);
}

/** Tasks whose run is going, as of the last look (every minute, and after a start or a stop). */
const activeTasks = new Set<string>();
export const taskRunning = (id: string): boolean => activeTasks.has(id);

/** Ends the run that is going; the task stays as it is and runs again at its next time. */
export async function stopTask(row: TaskRow, db: Db = getDb()): Promise<void> {
	if (fake()) {
		if (!activeTasks.delete(row.id)) return;
		const now = new Date().toISOString();
		const inv = crypto.randomUUID().replace(/-/g, '');
		const r = { inv, startedAt: now, finishedAt: now, result: 'signal', code: null };
		return recordRun(row, r, 'fake run stopped', db);
	}
	await agent.call('tasks.stop', { id: row.id }, { timeoutMs: 130_000 });
	activeTasks.delete(row.id);
	await collectRuns(db).catch(() => 0);
}

type Finished = {
	inv: string;
	startedAt: string | null;
	finishedAt: string | null;
	result: string | null;
	code: number | null;
};

function recordRun(row: TaskRow, r: Finished, output: string, db: Db): void {
	const ok = r.result === 'success';
	db.insert(taskRun)
		.values({
			taskId: row.id,
			inv: r.inv,
			startedAt: r.startedAt,
			finishedAt: r.finishedAt,
			ok,
			result: r.result ?? 'unknown',
			code: r.code,
			output
		})
		.onConflictDoNothing()
		.run();
	if (r.finishedAt && (!row.collectedUntil || r.finishedAt > row.collectedUntil)) {
		db.update(task).set({ collectedUntil: r.finishedAt }).where(eq(task.id, row.id)).run();
		row.collectedUntil = r.finishedAt;
	}
	// the oldest runs beyond the kept number go
	const keep = db
		.select({ id: taskRun.id })
		.from(taskRun)
		.where(eq(taskRun.taskId, row.id))
		.orderBy(desc(taskRun.startedAt), desc(taskRun.id))
		.limit(RUNS_KEPT)
		.all()
		.map((x) => x.id);
	db.delete(taskRun)
		.where(and(eq(taskRun.taskId, row.id), notInArray(taskRun.id, keep)))
		.run();
	announce(row, ok, r, output, db);
}

function announce(row: TaskRow, ok: boolean, r: Finished, output: string, db: Db): void {
	const tail = output.trim().split('\n').slice(-10).join('\n');
	if (row.notify === 'never')
		return void resolve(
			'task.failed',
			row.id,
			{ title: say('task_muted', { name: row.name }) },
			{ db }
		);
	if (!ok)
		fire(
			'task.failed',
			row.id,
			{
				severity: 'warning',
				title: say('task_failed', { name: row.name }),
				body: `${r.result ?? 'unknown'}${r.code !== null ? ` (exit ${r.code})` : ''}\n${tail}`,
				data: { task: row.id, code: r.code }
			},
			{ db }
		);
	else resolve('task.failed', row.id, { title: say('task_recovered', { name: row.name }) }, { db });
	if (row.notify === 'always' && ok)
		notify(
			'task.done',
			{
				key: row.id,
				severity: 'info',
				title: say('task_done', { name: row.name }),
				body: tail,
				data: { task: row.id }
			},
			{ db }
		);
}

/**
 * Where the agent stopped reading each task's run log: the next look gets only what was added
 * since. Kept in memory; after a restart the first look reads the logs whole (the checks below
 * skip what is stored already).
 */
const runCursors = new Map<string, { file: string; offset: number }>();

/** How many looks a run's output may fail to come before the run is recorded without it. */
const OUTPUT_TRIES = 3;
const outputFailed = new Map<string, number>();
/**
 * What a run wrote. An answer that did not come is thrown: the cursors stay, so the next look
 * reads the same run again, instead of storing it for good with no output and telling of a
 * failure with no reason (audit 2026-12-23). After the third look the run is recorded with the
 * reason in the place of its output, so that one unreadable log does not hold up the others.
 */
async function outputOf(inv: string): Promise<string> {
	try {
		const { output } = await agent.call('tasks.output', { inv });
		outputFailed.delete(inv);
		return output;
	} catch (err) {
		const tries = (outputFailed.get(inv) ?? 0) + 1;
		if (tries < OUTPUT_TRIES) {
			if (outputFailed.size > 1000) outputFailed.clear();
			outputFailed.set(inv, tries);
			throw err;
		}
		outputFailed.delete(inv);
		log.warn({ inv, err: errMessage(err) }, 'tasks: the output of a run could not be read');
		return `(the output of this run could not be read: ${errMessage(err)})`;
	}
}

/** One look at a time: the minute task and a "run now" that waits for its run share the cursors. */
const collectTurn = oneAtATime();

/** The minute task: stores the runs that ended since the last look, with their output. */
export function collectRuns(db: Db = getDb()): Promise<number> {
	return collectTurn(() => collectNow(db));
}

/**
 * After "run now": looks for the run every `stepMs` until it is stored or `timeoutMs` passed, so a
 * short task shows its result at once instead of at the next minute. null: still running.
 */
export async function waitForRun(
	id: string,
	since: string,
	db: Db = getDb(),
	{ timeoutMs = 15_000, stepMs = 1000 }: { timeoutMs?: number; stepMs?: number } = {}
): Promise<LastRun | null> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		await collectRuns(db).catch(() => 0);
		const r = lastRuns(db).get(id);
		if (r?.startedAt && r.startedAt >= since) return r;
		// E2E: a run that is going there never ends by itself
		if (Date.now() + stepMs > end || (fake() && activeTasks.has(id))) return null;
		await new Promise((res) => setTimeout(res, stepMs));
	}
}

async function collectNow(db: Db): Promise<number> {
	if (fake()) return 0;
	const rows = listTasks(db);
	if (rows.length === 0) return 0;
	const byId = new Map(rows.map((t) => [t.id, t]));
	const {
		runs,
		cursors,
		active = [],
		triggers = {},
		results = {}
	} = await agent.call('tasks.runs', {
		ids: rows.map((t) => t.id),
		cursors: Object.fromEntries(
			rows.flatMap((t) => {
				const c = runCursors.get(t.id);
				return c ? [[t.id, c]] : [];
			})
		)
	});
	const advance = (): void => {
		runCursors.clear();
		for (const [id, c] of Object.entries(cursors)) runCursors.set(id, c);
		activeTasks.clear();
		for (const id of active) activeTasks.add(id);
		for (const row of rows)
			unrecorded(row, triggers[row.id], active.includes(row.id), db, Date.now(), results[row.id]);
	};
	// a run that ended before the newest recorded one was taken already, even if the history no
	// longer keeps it (the agent's log lists more runs than the history keeps)
	const done = runs.filter((r) => {
		const until = byId.get(r.id)?.collectedUntil;
		return r.finishedAt && (!until || r.finishedAt >= until);
	});
	if (done.length === 0) {
		advance();
		return 0;
	}
	const known = new Set(
		db
			.select({ inv: taskRun.inv })
			.from(taskRun)
			.where(
				inArray(
					taskRun.inv,
					done.map((r) => r.inv)
				)
			)
			.all()
			.map((r) => r.inv)
	);
	let added = 0;
	for (const r of done) {
		const row = byId.get(r.id);
		if (!row || known.has(r.inv)) continue;
		recordRun(row, r, await outputOf(r.inv), db);
		added++;
	}
	// only once every run is stored: a failure above reads the same lines again next minute
	advance();
	return added;
}

/** How long after its time a run must have left a record before the panel says it did not. */
const RECORD_GRACE_MS = 3 * 60_000;
/** The result of a run the recorder left no line of. */
export const UNRECORDED = 'unrecorded';
/** Triggers already reported, by task: said once, not every minute. */
const reported = new Map<string, string>();

/**
 * A timer started its task and no run of that time is in the history: the task did not start, or
 * its record could not be written (a full disk). Nothing told anyone that the nightly tasks were
 * being skipped (audit 2026-12-23). A run that is going, or one that was still going at that
 * time, is no such case.
 */
export function unrecorded(
	row: TaskRow,
	trigger: string | undefined,
	running: boolean,
	db: Db = getDb(),
	now = Date.now(),
	/** What systemd says of the last run of the unit, when the agent read it. */
	result?: string
): boolean {
	if (!trigger || running || !row.enabled) return false;
	const at = Date.parse(trigger);
	if (!Number.isFinite(at) || now - at < RECORD_GRACE_MS || reported.get(row.id) === trigger)
		return false;
	// only what happened since the task was last saved: an older trigger says nothing of this one
	if (at < Date.parse(row.updatedAt)) return false;
	const near = new Date(at - 60_000).toISOString();
	const seen = db
		.select({ id: taskRun.id })
		.from(taskRun)
		.where(
			and(
				eq(taskRun.taskId, row.id),
				or(gte(taskRun.startedAt, near), gte(taskRun.finishedAt, near))
			)
		)
		.limit(1)
		.get();
	if (seen) return false;
	reported.set(row.id, trigger);
	// in the history as a run of its own, so that the page shows the gap and not only a notification
	// somebody may have missed (audit 2026-12-23); found again by its time after a restart
	db.insert(taskRun)
		.values({
			taskId: row.id,
			inv: `unrecorded-${row.id}-${at}`,
			startedAt: new Date(at).toISOString(),
			finishedAt: null,
			ok: false,
			result: UNRECORDED,
			code: null,
			output: `(no record of this run was written; systemd says of the last run: ${result ?? 'nothing'})`
		})
		.onConflictDoNothing()
		.run();
	if (row.notify === 'never') return true;
	fire(
		'task.failed',
		row.id,
		{
			severity: 'warning',
			title: say('task_failed', { name: row.name }),
			body: say('task_unrecorded', { time: trigger }),
			data: { task: row.id, code: null }
		},
		{ db }
	);
	return true;
}

/** The task's runs, newest first; the ones still going come from the agent. */
export const taskRuns = (id: string, db: Db = getDb()): TaskRunRow[] =>
	db
		.select()
		.from(taskRun)
		.where(eq(taskRun.taskId, id))
		.orderBy(desc(taskRun.startedAt), desc(taskRun.id))
		.limit(RUNS_KEPT)
		.all();

/** What the task list shows of a run (never its output). */
export type LastRun = Pick<TaskRunRow, 'startedAt' | 'ok' | 'code' | 'result'>;

/**
 * The newest run of each task: one indexed lookup per task (task_run_task_started_idx), reading
 * neither the older runs nor any output.
 */
export function lastRuns(db: Db = getDb()): Map<string, LastRun> {
	const out = new Map<string, LastRun>();
	for (const t of db.select({ id: task.id }).from(task).all()) {
		const r = db
			.select({
				startedAt: taskRun.startedAt,
				ok: taskRun.ok,
				code: taskRun.code,
				result: taskRun.result
			})
			.from(taskRun)
			.where(eq(taskRun.taskId, t.id))
			.orderBy(desc(taskRun.startedAt), desc(taskRun.id))
			.limit(1)
			.get();
		if (r) out.set(t.id, r);
	}
	return out;
}

/** Runs older than 90 days go even for a task that runs rarely. */
export async function pruneRuns(db: Db = getDb(), now = Date.now()): Promise<void> {
	await deleteInChunks(
		db,
		taskRun,
		lt(taskRun.startedAt, new Date(now - 90 * 86_400_000).toISOString())
	);
}

// ---- crontab ---------------------------------------------------------------------------------------

export type CrontabEntry = {
	file: string;
	line: number;
	text: string;
	user: string;
	schedule: string;
	command: string;
	/** Variables set above the line; the task exports them first. */
	env: Record<string, string>;
};

/** The entry as a task's command: cron gave the line these variables. */
export const entryCommand = (e: Pick<CrontabEntry, 'command' | 'env'>): string =>
	[...Object.entries(e.env).map(([k, v]) => `export ${k}=${shellQuote(v)}`), e.command].join('\n');

/** Hand-written crontab lines on the server; the E2E fakes have one per test project. */
export const fakeCrontab: CrontabEntry[] = ['desktop', 'phone'].map((p, i) => ({
	file: '/var/spool/cron/crontabs/root',
	line: i + 2,
	text: `*/10 * * * * /usr/local/bin/sync-${p}`,
	user: 'root',
	schedule: '*/10 * * * *',
	command: `/usr/local/bin/sync-${p}`,
	env: { SYNC_TARGET: 'nas one' }
}));
export async function listCrontab(): Promise<CrontabEntry[]> {
	if (fake()) return standsFor('tasks.crontabs', { entries: [...fakeCrontab] }).entries;
	return (await agent.call('tasks.crontabs', {})).entries;
}

export async function disableCrontabLine(
	e: Pick<CrontabEntry, 'file' | 'line' | 'text'>
): Promise<void> {
	if (fake()) {
		const i = fakeCrontab.findIndex(
			(x) => x.file === e.file && x.line === e.line && x.text === e.text
		);
		if (i < 0) throw new TaskError('the line changed');
		fakeCrontab.splice(i, 1);
		return;
	}
	await agent.call('tasks.crontabDisable', { file: e.file, line: e.line, text: e.text });
}
