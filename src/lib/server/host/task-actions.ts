// Server › Scheduled tasks: what the tab shows and its form actions. Every change rewrites the
// systemd units at once; when the agent refuses it, the previous row is put back.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { pageReads, type Reads } from '#lib/server/platform/reads.js';
import { errText } from '#lib/server/platform/error-text.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { guarded } from '#lib/server/platform/action-kit.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { audit } from '#lib/server/platform/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { getApp, inRoot, listApps } from '#lib/server/apps/apps.js';
import { isValidCron, nextRun, parseCron } from '#lib/server/platform/cron.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { listLoginUsers, userHomes } from '#lib/server/security/security.js';
import {
	createTask,
	deleteTask,
	getTask,
	listTasks,
	restoreTask,
	setTaskEnabled,
	syncTasks,
	taskProblem,
	taskInput,
	updateTask,
	type TaskRow
} from '#lib/server/host/tasks.js';
import {
	disableCrontabLine,
	entryCommand,
	listCrontab,
	type CrontabEntry
} from '#lib/server/host/crontab.js';
import {
	lastRuns,
	startTask,
	taskRunning,
	stopTask,
	waitForRun
} from '#lib/server/host/task-runs.js';
import { TASK_HOME, TASK_PRESETS, TASK_USER, type TaskView } from '#lib/tasks.js';
import * as m from '#lib/paraglide/messages.js';

type Outcome =
	| { kind: string; ok: true; id?: string; finished?: boolean | null }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

/** The next times a cron expression fires (server time); none when it is not valid. */
export function nextRuns(expr: string, count = 5, from = new Date()): string[] {
	if (!isValidCron(expr)) return [];
	const c = parseCron(expr);
	const out: string[] = [];
	let at: Date | null = from;
	while (out.length < count && (at = nextRun(c, at))) out.push(at.toISOString());
	return out;
}

export function taskView(t: TaskRow, appName: string, last: ReturnType<typeof lastRuns>): TaskView {
	const run = last.get(t.id);
	return {
		id: t.id,
		name: t.name,
		command: t.command,
		appId: t.appId ?? '',
		appName,
		user: t.user,
		cwd: t.cwd,
		schedule: t.schedule,
		timeoutMin: t.timeoutMin,
		persistent: t.persistent,
		notify: t.notify,
		enabled: t.enabled,
		nextRuns: t.enabled ? nextRuns(t.schedule) : [],
		running: taskRunning(t.id),
		problem: taskProblem(t.id),
		last: run ? { at: run.startedAt, ok: run.ok, code: run.code, result: run.result } : null
	};
}

/** Everything the tab shows: the tasks, the users and apps the form offers, the crontab lines. */
export async function loadTasks(reads: Reads = pageReads('tasks')) {
	const apps = listApps();
	const names = new Map(apps.map((a) => [a.id, a.name]));
	const last = lastRuns();
	const [logins, homes, crontab] = await Promise.all([
		reads.or(listLoginUsers(), ['root'], 'users'),
		reads.or(userHomes(), {}, 'homes'),
		// a crontab that could not be read is not one without lines
		reads.or(listCrontab(), [] as CrontabEntry[], 'crontab')
	]);
	const users = [...new Set([TASK_USER, ...logins, ...apps.map((a) => a.user)])];
	return {
		tasks: listTasks().map((t) => taskView(t, t.appId ? (names.get(t.appId) ?? '') : '', last)),
		apps: apps.map((a) => ({
			id: a.id,
			name: a.name,
			user: a.user,
			dir: inRoot(`${a.dir}/current`, a.rootDir)
		})),
		users,
		homes: Object.fromEntries(users.flatMap((u) => (homes[u] ? [[u, homes[u]]] : []))),
		crontab,
		/** What a new task's ready-made schedule shows before it is changed. */
		defaultRuns: nextRuns(TASK_PRESETS.daily)
	};
}

const fail = (kind: string, error: string, fieldErrors?: Record<string, string>): Outcome => ({
	kind,
	ok: false,
	error,
	fieldErrors
});

/** The task user, made the first time a task needs it (no login shell, no rights of its own). */
async function ensureTaskUser(): Promise<void> {
	const { users } = await agent.call('users.list', {});
	if (users.some((u) => u.name === TASK_USER)) return;
	await agent.call('users.create', {
		name: TASK_USER,
		home: TASK_HOME,
		shell: '/usr/sbin/nologin',
		system: true
	});
}

/**
 * The changes of the tasks, one at a time: each writes the units of all of them. A change that was
 * refused used to put back the row it had read, over what another administrator had saved meanwhile.
 */
const turns = oneAtATime();

class TaskGone extends Error {}

/** Applies a change and writes the units; the row is put back when the agent refuses. */
function change(
	event: RequestEvent,
	kind: string,
	id: string,
	work: () => TaskRow | void,
	detail?: Record<string, unknown>
): Promise<Outcome> {
	let row: TaskRow | void = undefined;
	const target = () => row?.id ?? id;
	return guarded(
		event,
		'tasks',
		kind,
		target,
		() =>
			turns(async () => {
				const before = id ? getTask(id) : undefined;
				// deleted while this one waited for its turn
				if (id && !before) throw new TaskGone();
				try {
					if (detail?.user === TASK_USER) await ensureTaskUser();
					row = work();
					await syncTasks(undefined, [target()]);
				} catch (err) {
					restoreTask(target(), before);
					await syncTasks().catch(() => undefined);
					throw err;
				}
				return { id: target() };
			}),
		detail,
		(err) => ({
			error:
				err instanceof TaskGone
					? m.tasks_error_gone()
					: m.tasks_error_agent({ error: errText(err) })
		})
	);
}

/** The form, checked: the schedule must parse, the app must exist, root is allowed but not offered first. */
async function readTask(event: RequestEvent) {
	const parsed = await parseForm(
		event.request,
		taskInput
			.extend({ id: z.string().max(64).default(''), preset: z.string().max(20).optional() })
			.strict()
	);
	if (!parsed.data) {
		const fe: Record<string, string> = {};
		for (const k of Object.keys(parsed.fieldErrors))
			fe[k] =
				k === 'name'
					? m.tasks_error_name()
					: k === 'command'
						? m.tasks_error_command()
						: k === 'cwd'
							? m.tasks_error_cwd()
							: k === 'timeoutMin'
								? m.tasks_error_timeout()
								: m.tasks_error_field();
		return { error: fail('save', m.tasks_error_invalid(), fe) };
	}
	const input = parsed.data;
	if (!isValidCron(input.schedule))
		return { error: fail('save', m.tasks_error_invalid(), { schedule: m.tasks_error_schedule() }) };
	if (input.appId) {
		const a = getApp(input.appId);
		if (!a)
			return { error: fail('save', m.tasks_error_invalid(), { appId: m.tasks_error_field() }) };
		// an app's task runs as the app, in its directory
		input.user = a.user;
	}
	return { input };
}

export const taskActions = {
	taskSave: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const read = await readTask(event);
		if (read.error) return read.error;
		const { id, preset, ...input } = read.input;
		void preset;
		if (id && !getTask(id)) return fail('save', m.tasks_error_invalid());
		return change(
			event,
			id ? 'update' : 'create',
			id,
			() => (id ? updateTask(id, input) : createTask(input)),
			{ schedule: input.schedule, user: input.user }
		);
	},

	taskRun: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: z.string().max(64) }).strict());
		const row = parsed.data ? getTask(parsed.data.id) : undefined;
		if (!row) return fail('run', m.tasks_error_invalid());
		// a second earlier: the unit's start time is read back in whole seconds
		const since = new Date(Date.now() - 1000).toISOString();
		try {
			await startTask(row);
		} catch (err) {
			return fail('run', m.tasks_error_agent({ error: errText(err) }));
		}
		audit(signedIn(event).username, 'tasks.run', row.id, undefined, event.getClientAddress());
		// a short task ends while the dialog waits: its run is in the history the page reloads with
		const run = await waitForRun(row.id, since);
		return { kind: 'run', ok: true, id: row.id, finished: run === null ? null : run.ok };
	},

	taskStop: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: z.string().max(64) }).strict());
		const row = parsed.data ? getTask(parsed.data.id) : undefined;
		if (!row) return fail('stop', m.tasks_error_invalid());
		try {
			await stopTask(row);
		} catch (err) {
			return fail('stop', m.tasks_error_agent({ error: errText(err) }));
		}
		audit(signedIn(event).username, 'tasks.stop', row.id, undefined, event.getClientAddress());
		return { kind: 'stop', ok: true, id: row.id };
	},

	taskToggle: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z.object({ id: z.string().max(64), enabled: z.enum(['0', '1']) }).strict()
		);
		if (!parsed.data || !getTask(parsed.data.id)) return fail('toggle', m.tasks_error_invalid());
		const { id, enabled } = parsed.data;
		return change(event, enabled === '1' ? 'enable' : 'disable', id, () =>
			setTaskEnabled(id, enabled === '1')
		);
	},

	taskDelete: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ id: z.string().max(64) }).strict());
		if (!parsed.data || !getTask(parsed.data.id)) return fail('delete', m.tasks_error_invalid());
		const id = parsed.data.id;
		return change(event, 'delete', id, () => deleteTask(id));
	},

	/** A crontab line becomes a task; the line is commented out only once the task is in place. */
	taskImport: async (event: RequestEvent): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(
			event.request,
			z
				.object({
					file: z.string().max(500),
					line: z.coerce.number().int().min(1),
					text: z.string().max(4096)
				})
				.strict()
		);
		if (!parsed.data) return fail('import', m.tasks_error_invalid());
		const entry = (await listCrontab()).find(
			(e) =>
				e.file === parsed.data.file && e.line === parsed.data.line && e.text === parsed.data.text
		);
		if (!entry || !isValidCron(entry.schedule)) return fail('import', m.tasks_error_import());
		let home: string | undefined;
		try {
			home = (await userHomes())[entry.user];
		} catch (err) {
			return fail('import', m.tasks_error_agent({ error: errText(err) }));
		}
		// cron does not run a line of a user the server does not have either
		if (!home) return fail('import', m.tasks_error_import_user({ user: entry.user }));
		const name = entry.command.replace(/\s+/g, ' ').slice(0, 60);
		const done = await change(
			event,
			'import',
			'',
			() =>
				createTask({
					name,
					command: entryCommand(entry),
					appId: '',
					user: entry.user,
					cwd: home,
					schedule: entry.schedule,
					timeoutMin: 60,
					persistent: 'off',
					notify: 'fail'
				}),
			{ file: entry.file, line: entry.line }
		);
		if (!done.ok) return done;
		try {
			await disableCrontabLine(entry);
		} catch (err) {
			// two copies would run: the new task goes again
			const id = done.id ?? '';
			deleteTask(id);
			await syncTasks().catch(() => undefined);
			return fail('import', m.tasks_error_agent({ error: errText(err) }));
		}
		return done;
	}
};
