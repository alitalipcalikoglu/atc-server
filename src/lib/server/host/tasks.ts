// Scheduled tasks: commands the server runs on a cron schedule. The panel keeps them in its database
// and hands the whole list to the agent (`tasks.sync`), which writes one systemd service and timer
// per task, so a task runs even while the panel is stopped. Each minute the panel collects the
// finished runs with their output and notifies about failures.
import { setTimeout as sleep } from 'node:timers/promises';
import { agent } from '#lib/server/agent/client.js';
import { appTaskEnv } from '#lib/server/apps/app-scripts.js';
import { slugify } from '#lib/server/platform/slug.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { app, task } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { keyedTurns } from '#lib/server/platform/turns.js';
import { type Cron, type CronField, parseCron } from '#lib/server/platform/cron.js';
import { errText } from '#lib/server/platform/error-text.js';
import { unixName } from '#lib/shared/agent/ops/schemas.js';
import { TASK_NOTIFY } from '#lib/tasks.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

export type TaskRow = typeof task.$inferSelect;

/** In the order of systemd, whose week starts on Monday: it refuses `Sun..Tue`. */
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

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
	const days = new Set([...c.dow].map((d) => d % 7 || 7));
	const named = list(days, 1, 7, (d) => DAYS[d - 1]);
	// all seven days are none to name: systemd reads no `*` there
	const dow = named === '*' ? '' : `${named} `;
	const dom = list(c.dom, 1, 31);
	const withDow = `${dow}*-${month}-* ${time}`;
	const withDom = `*-${month}-${dom} ${time}`;
	if (!c.domAny && !c.dowAny) return [withDow, withDom];
	// a field that starts with a star: both must match, as systemd itself has it
	return [`${dow}*-${month}-${dom} ${time}`];
}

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
export const syncTasks = (
	db: Db = getDb(),
	changed: readonly string[] = [],
	deps: Pick<typeof agent, 'call'> = agent
): Promise<TaskProblem[]> => turns.inTurn('sync', () => syncNow(db, changed, deps));

/**
 * One at a time, whoever asks (a page, an app that changed, the start of the panel), and the tasks are
 * read once the turn has come: the agent removes the timer of every task that is not on the list it
 * gets, and a list from before a task was added took that task's timer away.
 */
const turns = keyedTurns();

async function syncNow(
	db: Db,
	changed: readonly string[],
	deps: Pick<typeof agent, 'call'>
): Promise<TaskProblem[]> {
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
	// variables of its app, and all together did not fit one frame of the agent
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
 * task was saved or the panel started. Nothing to do for an app without tasks.
 */
export async function syncAppTasks(
	appId: string,
	db: Db = getDb(),
	deps: Pick<typeof agent, 'call'> = agent
): Promise<void> {
	const ids = listTasks(db)
		.filter((t) => t.appId === appId)
		.map((t) => t.id);
	if (ids.length === 0) return;
	try {
		await syncTasks(db, ids, deps);
	} catch (err) {
		throw err instanceof TaskError ? err : new TaskError(errText(err));
	}
}

/**
 * After a deploy, which may have given the app another Node version (a way back brings that of its
 * release): the tasks carry the folder of it, and went on with one that could be removed meanwhile.
 */
export const tasksAfterDeploy = (
	appId: string,
	db: Db = getDb(),
	deps: Pick<typeof agent, 'call'> = agent
): Promise<void> =>
	syncAppTasks(appId, db, deps).catch((err: unknown) =>
		log.warn({ err, app: appId }, 'the tasks of a deployed app were not written again')
	);

const BOOT_RETRY_MS = [3_000, 10_000, 30_000, 60_000];

/** Writes the units when the panel starts: a restored database brings its tasks back. */
export async function syncTasksOnBoot(waits: readonly number[] = BOOT_RETRY_MS): Promise<void> {
	for (const ms of waits) {
		await sleep(ms, undefined, { ref: false });
		try {
			await syncTasks();
			return;
		} catch (err) {
			log.warn({ err }, 'scheduled tasks not written at start');
		}
	}
}
