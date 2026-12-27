// The runs of the scheduled tasks: started, stopped, collected from the system and told about.
import { setTimeout as sleep } from 'node:timers/promises';
import { agent } from '#lib/server/agent/client.js';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { task, taskRun } from '#lib/server/db/schema.js';
import { fake } from '#lib/server/fake.js';
import { listTasks, type TaskRow } from '#lib/server/host/tasks.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { cronMatches, parseCron, skippedMatch } from '#lib/server/platform/cron.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { and, desc, eq, gte, inArray, lt, notInArray, or } from 'drizzle-orm';

export type TaskRunRow = typeof taskRun.$inferSelect;

/** Runs kept per task. */
export const RUNS_KEPT = 50;

/** "Run now": the same unit the timer starts, so the run lands in the history the same way. */
export async function startTask(row: TaskRow): Promise<void> {
	await agent.call('tasks.start', { id: row.id });
	activeTasks.add(row.id);
}

/** Tasks whose run is going, as of the last look (every minute, and after a start or a stop). */
const activeTasks = new Set<string>();
export const taskRunning = (id: string): boolean => activeTasks.has(id);

/** Ends the run that is going; the task stays as it is and runs again at its next time. */
export async function stopTask(row: TaskRow, db: Db = getDb()): Promise<void> {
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
 * failure with no reason. After the third look the run is recorded with the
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
		await sleep(stepMs);
	}
}

async function collectNow(db: Db): Promise<number> {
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
 * being skipped. A run that is going, or one that was still going at that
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
	// somebody may have missed; found again by its time after a restart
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

/**
 * Starts the tasks whose time the clocks jumped over a moment ago: systemd waits for a time of day
 * that did not come that night and takes the next one, a day (or a month) later. One that runs every
 * hour, or is due now anyway, has lost nothing.
 */
export async function runSkippedTasks(
	now = new Date(),
	db: Db = getDb(),
	start: (row: TaskRow) => Promise<void> = startTask
): Promise<number> {
	let started = 0;
	for (const row of listTasks(db)) {
		if (!row.enabled) continue;
		const cron = parseCron(row.schedule);
		if (cron.hour.size === 24 || cronMatches(cron, now) || !skippedMatch(cron, now)) continue;
		log.info({ task: row.id }, 'the clocks jumped over the time of a task: running it now');
		await start(row).then(
			() => started++,
			(err: unknown) => log.warn({ err, task: row.id }, 'a task of a skipped hour did not start')
		);
	}
	return started;
}

/** Where the clocks change they change on the hour or the half of it. */
export const registerSkippedTasks = (): void =>
	schedule('tasks.skipped', '0,30 * * * *', () => runSkippedTasks(), { light: true });
