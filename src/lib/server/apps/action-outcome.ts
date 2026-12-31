// What an action of an application answers: the problems of its fields, and the reason of a failure in words.
import { revisionOf } from '#lib/server/platform/revision.js';
import { goneTo } from '#lib/server/platform/gone.js';
import * as m from '#lib/paraglide/messages.js';
import {
	appEnv,
	AppError,
	appRecipe,
	type AppRow,
	appSharedPaths,
	getApp
} from '#lib/server/apps/apps.js';
import { type AppInput } from '#lib/server/apps/app-input.js';
import { phpOf } from '#lib/server/apps/php-settings.js';
import { TaskError } from '#lib/server/host/tasks.js';
import {
	type Explain,
	guarded as runGuarded,
	type Outcome
} from '#lib/server/platform/action-kit.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

export type AppOutcome = Outcome & {
	/** Paths that cannot be kept by name: the running release holds files of its own there. */
	unmoved?: string[];
};

export const invalid = (kind: string, fieldErrors: Record<string, string> = {}): AppOutcome => ({
	kind,
	ok: false,
	error: m.apps_error_invalid(),
	fieldErrors
});

const fieldMessage: Record<string, () => string> = {
	name: m.apps_error_name,
	url: m.apps_error_url,
	branch: m.apps_error_branch,
	accountId: m.apps_error_account,
	repo: m.apps_error_repo,
	rootDir: m.apps_error_folder,
	startCommand: m.apps_error_command,
	staticDir: m.apps_error_folder,
	script: m.apps_error_script,
	args: m.apps_error_args,
	instances: m.apps_error_instances,
	execMode: m.apps_error_invalid,
	nodeVersion: m.apps_error_node_version,
	phpVersion: m.apps_error_php_version,
	phpDir: m.apps_error_folder,
	phpMemory: m.apps_error_php_number,
	phpUpload: m.apps_error_php_number,
	phpSeconds: m.apps_error_php_number,
	phpChildren: m.apps_error_php_number,
	healthPath: m.apps_error_health_path,
	healthTimeoutSec: m.apps_error_health_timeout,
	healthStatuses: m.apps_error_health_statuses,
	maxMemoryMb: m.apps_error_max_memory,
	diskLimit: m.apps_error_disk_limit,
	recipe: m.apps_error_recipe,
	sharedPaths: m.apps_error_shared_paths,
	env: m.apps_error_env
};

/** Zod issue path of `appInput` -> the form field it belongs to. */
function formField(path: readonly PropertyKey[]): string {
	const [head, sub] = path;
	if (head === 'source') return String(sub ?? 'url');
	if (head === 'php') return `php${String(sub).replace(/^./, (c) => c.toUpperCase())}`;
	if (head === 'healthTimeoutMs') return 'healthTimeoutSec';
	if (head === 'maxMemory') return 'maxMemoryMb';
	if (head === 'diskLimitMb') return 'diskLimit';
	return String(head ?? '_form');
}

export function issueErrors(error: z.ZodError): Record<string, string> {
	const out: Record<string, string> = {};
	for (const issue of error.issues) {
		const key = formField(issue.path);
		out[key] ??= fieldMessage[key]?.() ?? m.apps_error_invalid();
	}
	return out;
}

const explain: Explain = (err) => {
	// the app is saved; what did not follow is said, not passed over
	if (err instanceof TaskError) return { error: m.apps_tasks_not_updated({ error: err.message }) };
	if (!(err instanceof AppError)) return null;
	const message = fieldMessage[err.field]?.() ?? err.message;
	return { error: message, fieldErrors: { [err.field]: message } };
};
export const guarded = (
	event: RequestEvent,
	kind: string,
	target: string,
	work: Parameters<typeof runGuarded>[4]
): Promise<AppOutcome> => runGuarded(event, 'apps', kind, target, work, undefined, explain);

/** The app that a form names; an unknown id sends the user back to the list. */
export function ownApp(id: string | undefined): AppRow {
	const row = id ? getApp(id) : undefined;
	if (!row) goneTo('/apps');
	return row;
}

/** The editable part of a row as `appInput` data (env and recipe stay as they are). */
export function inputOf(row: AppRow): Omit<AppInput, 'source'> {
	return {
		name: row.name,
		rootDir: row.rootDir,
		startCommand: row.startCommand,
		staticDir: row.staticDir,
		script: row.script,
		args: z.array(z.string()).parse(JSON.parse(row.args)),
		execMode: row.execMode,
		instances: row.instances,
		nodeVersion: row.nodeVersion,
		php: phpOf(row),
		nodeEnv: row.nodeEnv,
		env: appEnv(row),
		recipe: appRecipe(row),
		sharedPaths: appSharedPaths(row),
		healthPath: row.healthPath,
		healthTimeoutMs: row.healthTimeoutMs,
		healthStatuses: row.healthStatuses,
		maxMemory: row.maxMemory,
		diskLimitMb: row.diskLimitMb
	};
}

/** The revision of each form of an application's page. */
export function appRevisions(row: AppRow): Record<'settings' | 'env' | 'recipe', string> {
	const { env, nodeEnv, recipe, ...settings } = inputOf(row);
	return {
		settings: revisionOf(settings),
		env: revisionOf({ env, nodeEnv }),
		recipe: revisionOf({ recipe, start: row.startAfterDeploy })
	};
}

/** The answer to a form whose values were changed by somebody else while it was open. */
export const changedMeanwhile = (kind: string): AppOutcome => ({
	kind,
	ok: false,
	error: m.form_changed_meanwhile(),
	fieldErrors: {}
});
