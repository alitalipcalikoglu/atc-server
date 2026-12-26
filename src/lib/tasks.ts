// Scheduled task vocabulary shared by the server (src/lib/server/host/tasks.ts) and the pages.
import type { OpResult } from '#lib/shared/agent/ops.js';

export const TASK_NOTIFY = ['fail', 'always', 'never'] as const;
export type TaskNotify = (typeof TASK_NOTIFY)[number];

/** Ready-made schedules; anything else is a cron expression typed in. */
export const TASK_PRESETS = {
	every5: '*/5 * * * *',
	hourly: '0 * * * *',
	daily: '0 3 * * *',
	weekly: '0 3 * * 1',
	monthly: '0 3 1 * *'
} as const;
export type TaskPreset = keyof typeof TASK_PRESETS | 'custom';
export const taskPresetFor = (cron: string): TaskPreset =>
	(Object.entries(TASK_PRESETS).find(([, c]) => c === cron.trim())?.[0] as TaskPreset) ?? 'custom';

export type TaskView = {
	id: string;
	name: string;
	command: string;
	appId: string;
	appName: string;
	user: string;
	cwd: string;
	schedule: string;
	timeoutMin: number;
	persistent: boolean;
	notify: TaskNotify;
	enabled: boolean;
	nextRuns: string[];
	/** A run is going now (as of the last look). */
	running: boolean;
	/** Why the server did not take this task at the last write (its account is gone…); else null. */
	problem: string | null;
	last: { at: string | null; ok: boolean; code: number | null; result: string } | null;
};

export type TaskRunView = {
	id: number;
	startedAt: string | null;
	finishedAt: string | null;
	ok: boolean;
	result: string;
	code: number | null;
	output: string;
};

/**
 * The task user that belongs to no app and has no rights: a system account without a login shell,
 * made the first time a task uses it. Offered first, ahead of app users and root.
 */
export const TASK_USER = 'atc-task';
export const TASK_HOME = '/var/lib/atc-task';

/**
 * The folder a new task of `user` starts in: the home the server has for the user. The task user may
 * not be made yet; any other unknown one gives none, and the field is filled in by hand.
 */
export const taskHome = (user: string, homes: Readonly<Record<string, string>>): string =>
	homes[user] ?? (user === TASK_USER ? TASK_HOME : '');

/** Whom a new task runs as until another is chosen: the task user, else the first who is not root. */
export const taskFirstUser = (users: readonly string[]): string =>
	users.includes(TASK_USER) ? TASK_USER : (users.find((u) => u !== 'root') ?? users[0] ?? 'root');

/** An app a task can belong to. */
export type TaskAppChoice = { id: string; name: string; user: string; dir: string };
/** A hand-written line of a crontab, as the agent reads it. */
export type CrontabLine = OpResult<'tasks.crontabs'>['entries'][number];
