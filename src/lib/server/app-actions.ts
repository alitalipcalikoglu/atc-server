// Form-action bodies of /apps and /apps/[id]: parse, mutate the `app` row or its process, audit.
// Pages re-export the ones they need; each returns an outcome the FormDialog/enhance wrappers show.
import { pm2Name } from '#lib/server/app-names.js';
import { inAppTurn } from '#lib/server/app-turn.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { cacheInUse, clearCaches } from '#lib/server/app-caches.js';
import { retryPausedNow } from '#lib/server/backup-pause.js';
import { errMessage, errText } from '#lib/server/error-text.js';
import { fake } from '#lib/server/fake.js';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { because } from '#lib/server/retry.js';
import {
	appAction,
	fakeSetProcess,
	flushAppLogs,
	installRuntime,
	listRuntimes,
	runningOn,
	removeRuntime,
	resolveRuntime
} from '#lib/server/app-runtime.js';
import {
	appEnv,
	AppError,
	appInput,
	appRecipe,
	appSharedPaths,
	appSource,
	createApp,
	deleteAppRow,
	deleteDeployRows,
	ALL_DEPLOYS,
	destroyApp,
	ensureDeployKey,
	envSchema,
	getApp,
	keptPath,
	listApps,
	lastOkCommit,
	listDeploySummaries,
	parseSharedPaths,
	provisionApp,
	recipeStep,
	NODE_ENV_PRESETS,
	nodeEnvValue,
	RESERVED_ENV,
	setAppSource,
	setBackupBeforeDeploy,
	setZeroDowntime,
	setProcessExpected,
	type AppInput,
	type AppRow,
	setStartAfterDeploy,
	updateApp,
	currentRoot
} from '#lib/server/apps.js';
import { parseEnv } from '#lib/env-text.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { startAudited } from '#lib/server/action-kit.js';
import type { FailureReason } from '#lib/server/failure.js';
import { appWorkRunning, listPackageScripts, startScript } from '#lib/server/app-scripts.js';
import { deleteJobKind, deployRunning, startDeploy } from '#lib/server/deploy-jobs.js';
import { appPorts, busyPorts } from '#lib/server/host-ports.js';
import { remoteHead, restartCurrent, splitArgs } from '#lib/server/deploy.js';
import { syncAppTasks, syncTasks, TaskError } from '#lib/server/tasks.js';
import { dropHook, leaveRepository } from '#lib/server/deploy-hooks.js';
import { parseForm } from '#lib/server/forms.js';
import {
	isReleaseDir,
	listReleaseDirs,
	orphanDirs,
	removeReleaseDirs
} from '#lib/server/release-dirs.js';
import { accountAccess, dropDeployKey, removeMirror } from '#lib/server/git-access.js';
import {
	cleanFolder,
	folderField,
	readSource,
	replaceSource,
	SOURCE_FIELDS,
	sourceForm
} from '#lib/server/source-input.js';
import { handOver, JobConflictError, runningJob, startJob } from '#lib/server/jobs.js';
import { probeRepo } from '#lib/server/repo-probe.js';
import { persistWrite, unmovedPaths } from '#lib/server/release-writes.js';
import { satisfies } from '#lib/shared/node-range.js';
import { applyCaddy, listSites } from '#lib/server/sites.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';
import { diskLimitMb, HEALTH_STATUSES_DEFAULT } from '#lib/apps.js';
import { quotaStatus, setDiskLimit, type QuotaStatus } from '#lib/server/disk-quota.js';

/** Why a disk limit cannot be set on this server, or null when it can (or nothing changes). */
export async function diskLimitProblem(
	next: number | null,
	current: number | null,
	status: () => Promise<QuotaStatus> = quotaStatus
): Promise<string | null> {
	if (next === current || next === null) return null;
	let s: QuotaStatus;
	try {
		s = await status();
	} catch (err) {
		// not "limits are off": the true reason, so that nobody goes to turn on what is on
		return m.apps_error_disk_limit_unread({ reason: errText(err) });
	}
	if (s.state === 'on') return null;
	if (s.state === 'unsupported')
		return s.reason === 'container'
			? m.apps_error_disk_limit_container()
			: s.reason === 'xfs'
				? m.apps_error_disk_limit_xfs()
				: m.apps_error_disk_limit_fstype({ fstype: s.fstype });
	return m.apps_error_disk_limit_off();
}

/**
 * Puts a changed limit on the app user. A limit removed needs nothing only when the server says
 * that quota is off or cannot be had; a state that could not be read fails the save, so that the
 * panel never shows "no limit" while the kernel goes on holding the old one (audit 2026-12-23).
 */
export async function applyDiskLimit(
	user: string,
	next: number | null,
	current: number | null,
	d: { status: () => Promise<QuotaStatus>; set: typeof setDiskLimit } = {
		status: quotaStatus,
		set: setDiskLimit
	}
): Promise<void> {
	if (next === current) return;
	if (next === null) {
		let state: QuotaStatus['state'];
		try {
			state = (await d.status()).state;
		} catch (err) {
			throw new Error(m.apps_error_disk_limit_unread({ reason: errText(err) }), { cause: err });
		}
		if (state !== 'on') return;
	}
	await d.set(user, next);
}

export type AppOutcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| {
			kind: string;
			ok: false;
			error: string;
			fieldErrors?: Record<string, string>;
			/** What kind of failure it was, when the error says (action-kit's `Outcome`). */
			reason?: FailureReason;
			/** Paths that cannot be kept by name: the running release holds files of its own there. */
			unmoved?: string[];
	  };

const invalid = (kind: string, fieldErrors: Record<string, string> = {}): AppOutcome => ({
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
	if (head === 'healthTimeoutMs') return 'healthTimeoutSec';
	if (head === 'maxMemory') return 'maxMemoryMb';
	if (head === 'diskLimitMb') return 'diskLimit';
	return String(head ?? '_form');
}

function issueErrors(error: z.ZodError): Record<string, string> {
	const out: Record<string, string> = {};
	for (const issue of error.issues) {
		const key = formField(issue.path);
		out[key] ??= fieldMessage[key]?.() ?? m.apps_error_invalid();
	}
	return out;
}

async function guarded(
	event: RequestEvent,
	kind: string,
	target: string,
	work: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void
): Promise<AppOutcome> {
	const actor = signedIn(event).username;
	try {
		const extra = (await work()) ?? {};
		audit(actor, `apps.${kind}`, target, undefined, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		audit(
			actor,
			`apps.${kind}.failed`,
			target,
			{ error: errMessage(err) },
			event.getClientAddress()
		);
		// the app is saved; what did not follow is said, not passed over
		if (err instanceof TaskError)
			return { kind, ok: false, error: m.apps_tasks_not_updated({ error: err.message }) };
		if (err instanceof AppError) {
			const message = fieldMessage[err.field]?.() ?? err.message;
			return { kind, ok: false, error: message, fieldErrors: { [err.field]: message } };
		}
		return { kind, ok: false, error: errText(err) };
	}
}

/** The app that a form names; an unknown id sends the user back to the list. */
export function ownApp(id: string | undefined): AppRow {
	const row = id ? getApp(id) : undefined;
	if (!row) redirect(303, localizeHref('/apps'));
	return row;
}

const num = (s: string | undefined): number | undefined =>
	s === undefined || s.trim() === '' ? undefined : Number(s);

const FORM_FIELDS = new Set<string>([
	'sharedPaths',
	'name',
	...SOURCE_FIELDS,
	'rootDir',
	'startMode',
	'startCommand',
	'staticDir',
	'script',
	'args',
	'nodeVersion',
	'instances',
	'execMode',
	'healthPath',
	'healthTimeoutSec',
	'healthStatuses',
	'maxMemoryMb',
	'diskLimit',
	'diskLimitUnit',
	'env',
	'id'
]);

async function readRaw(event: RequestEvent): Promise<Record<string, string> | null> {
	const parsed = await parseForm(event.request, z.record(z.string(), z.string().max(65_536)));
	if (!parsed.data || Object.keys(parsed.data).some((k) => !FORM_FIELDS.has(k))) return null;
	return parsed.data;
}

/** The editable part of a row as `appInput` data (env and recipe stay as they are). */
function inputOf(row: AppRow): Omit<AppInput, 'source'> {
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

function overlay(raw: Record<string, string>, base: Partial<AppInput>): unknown {
	const instances = num(raw.instances) ?? base.instances ?? 1;
	const input: Record<string, unknown> = { ...base };
	if (raw.name !== undefined) input.name = raw.name;
	if (raw.rootDir !== undefined) input.rootDir = cleanFolder(raw.rootDir);
	// one way of starting at a time: what belongs to the others is emptied
	if (raw.startMode !== undefined) {
		input.script = raw.startMode === 'script' ? (raw.script ?? '') : '';
		input.startCommand = raw.startMode === 'command' ? (raw.startCommand ?? '') : '';
		input.staticDir = raw.startMode === 'static' ? cleanFolder(raw.staticDir ?? '') || '.' : '';
	}
	if (raw.args !== undefined) input.args = splitArgs(raw.args);
	if (raw.instances !== undefined) input.instances = instances;
	if (raw.execMode !== undefined || raw.instances !== undefined)
		input.execMode = instances > 1 && raw.execMode === 'cluster' ? 'cluster' : 'fork';
	if (raw.nodeVersion !== undefined) input.nodeVersion = raw.nodeVersion || null;
	if (raw.sharedPaths !== undefined) input.sharedPaths = parseSharedPaths(raw.sharedPaths);
	if (raw.env !== undefined) input.env = parseEnv(raw.env).env;
	if (raw.healthPath !== undefined) input.healthPath = raw.healthPath.trim() || null;
	if (raw.healthStatuses !== undefined) input.healthStatuses = raw.healthStatuses;
	if (raw.healthTimeoutSec !== undefined) {
		const s = num(raw.healthTimeoutSec);
		input.healthTimeoutMs = s === undefined ? undefined : s * 1000;
	}
	if (raw.maxMemoryMb !== undefined) {
		const mb = num(raw.maxMemoryMb);
		input.maxMemory = mb === undefined ? null : `${mb}M`;
	}
	if (raw.diskLimit !== undefined)
		input.diskLimitMb = diskLimitMb(raw.diskLimit, raw.diskLimitUnit ?? 'GB');
	return input;
}

// ---- create / settings ---------------------------------------------------------------------------

export async function createAppAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const raw = await readRaw(event);
	if (!raw) return invalid('create');
	const read =
		raw.sourceKind === 'archive'
			? ({ ok: true, source: { kind: 'archive' } } as const)
			: readSource(raw);
	const result = appInput.safeParse({
		...(overlay(raw, {}) as object),
		source: read.ok ? read.source : { kind: 'archive' }
	});
	if (!read.ok || !result.success)
		return invalid('create', {
			...(result.success ? {} : issueErrors(result.error)),
			...(read.ok ? {} : read.fieldErrors)
		});
	const input = result.data;
	const diskProblem = await diskLimitProblem(input.diskLimitMb, null);
	if (diskProblem) return invalid('create', { diskLimit: diskProblem });
	let id = '';
	return guarded(event, 'create', input.name, async () => {
		const busy = await busyPorts(appPorts());
		const row = createApp(input, undefined, [...appPorts(), ...busy]);
		id = row.id;
		try {
			await provisionApp(row);
			await applyDiskLimit(row.user, input.diskLimitMb, null);
		} catch (err) {
			deleteAppRow(row.id);
			throw err;
		}
		// an account's repository is cloned with its token; any other address needs the app's own key,
		// which can also be created later from the deploy tab, so a failure here is not fatal
		if (input.source.kind === 'git' && !input.source.accountId)
			await ensureDeployKey(row).catch(() => undefined);
		return { id };
	});
}

export async function updateAppAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const raw = await readRaw(event);
	if (!raw) return invalid('update');
	const row = ownApp(event.params.id ?? raw.id);
	const result = appInput.omit({ source: true }).safeParse(overlay(raw, inputOf(row)));
	if (!result.success) return invalid('update', issueErrors(result.error));
	const next = result.data.diskLimitMb;
	const diskProblem = await diskLimitProblem(next, row.diskLimitMb);
	if (diskProblem) return invalid('update', { diskLimit: diskProblem });
	// a path named here is linked at the next deploy, and what the running release holds there would
	// stay behind: those files are moved first ("make persistent"). When the release cannot be
	// looked at, the deploy itself refuses (sharedSteps).
	const had = new Set(appSharedPaths(row));
	const added = result.data.sharedPaths.filter((p) => !had.has(p));
	const unmoved = await unmovedPaths(row, added).catch(() => [] as string[]);
	if (unmoved.length)
		return {
			...invalid('update', {
				sharedPaths: m.apps_error_shared_unmoved({ paths: unmoved.join(', ') })
			}),
			unmoved
		};
	return guarded(event, 'update', row.id, async () => {
		// the limit first: a refused limit leaves the saved settings as they were
		await applyDiskLimit(row.user, next, row.diskLimitMb);
		updateApp(row.id, result.data);
		await syncAppTasks(row.id);
	});
}

// ---- environment, recipe, source -----------------------------------------------------------------

export type EnvProblems = { reserved: string[]; badLines: number[] };

/** Lines the editor must refuse: reserved keys (set by the panel) and lines that are no KEY=value. */
export function envProblems(text: string): EnvProblems {
	const { env, badLines } = parseEnv(text);
	return { reserved: Object.keys(env).filter((k) => RESERVED_ENV.has(k)), badLines };
}

export async function envAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				env: z.string().max(200_000),
				nodeEnv: z.enum([...NODE_ENV_PRESETS, 'custom']).default('production'),
				nodeEnvCustom: z.string().max(80).default('')
			})
			.strict()
	);
	if (!parsed.data) return invalid('env');
	const mode = nodeEnvValue.safeParse(
		parsed.data.nodeEnv === 'custom' ? parsed.data.nodeEnvCustom : parsed.data.nodeEnv
	);
	if (!mode.success) return invalid('env', { nodeEnvCustom: m.apps_env_mode_error() });
	const { reserved, badLines } = envProblems(parsed.data.env);
	if (reserved.length > 0 || badLines.length > 0) {
		const message =
			reserved.length > 0
				? m.apps_env_error_reserved({ keys: reserved.join(', ') })
				: m.apps_env_error_line({ line: badLines[0] });
		return { kind: 'env', ok: false, error: message, fieldErrors: { env: message } };
	}
	const env = envSchema.safeParse(parseEnv(parsed.data.env).env);
	if (!env.success) return invalid('env', { env: m.apps_error_env() });
	return guarded(event, 'env', row.id, async () => {
		updateApp(row.id, { ...inputOf(row), env: env.data, nodeEnv: mode.data });
		await syncAppTasks(row.id);
	});
}

export async function recipeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ recipe: z.string().max(60_000), start: z.enum(['on', 'off']) }).strict()
	);
	if (!parsed.data) return invalid('recipe');
	let steps: unknown;
	try {
		steps = JSON.parse(parsed.data.recipe);
	} catch {
		return invalid('recipe', { recipe: m.apps_error_recipe() });
	}
	const recipe = z.array(recipeStep).max(30).safeParse(steps);
	if (!recipe.success) return invalid('recipe', { recipe: m.apps_error_recipe() });
	return guarded(event, 'recipe', row.id, () => {
		updateApp(row.id, { ...inputOf(row), recipe: recipe.data });
		setStartAfterDeploy(row.id, parsed.data.start === 'on');
	});
}

/** Whether a deploy saves the app's databases before its steps run. */
export async function backupBeforeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ value: z.enum(['true', 'false']) }).strict()
	);
	if (!parsed.data) return invalid('backupBefore');
	const on = parsed.data.value === 'true';
	return guarded(event, 'backupBefore', row.id, () => setBackupBeforeDeploy(row.id, on));
}

/** Whether a deploy checks the new release beside the live one before the visitors get it. */
export async function zeroDowntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ value: z.enum(['true', 'false']) }).strict()
	);
	if (!parsed.data) return invalid('zeroDowntime');
	const on = parsed.data.value === 'true';
	return guarded(event, 'zeroDowntime', row.id, () => setZeroDowntime(row.id, on));
}

/** The healthy codes of one app go from `200-499` to the default range. */
export async function strictHealthAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'strictHealth', row.id, () => {
		updateApp(row.id, { ...inputOf(row), healthStatuses: HEALTH_STATUSES_DEFAULT });
	});
}

export async function sourceAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(event.request, sourceForm);
	const read = parsed.data ? readSource(parsed.data) : null;
	if (!read?.ok)
		return {
			kind: 'source',
			ok: false,
			error: m.apps_error_invalid(),
			fieldErrors: read?.fieldErrors ?? {}
		};
	return guarded(event, 'source', row.id, async () => {
		const before = appSource(row);
		const next = replaceSource(before, read.source, parsed.data?.sourceKind);
		// a webhook the panel added to the old repository goes with it; one that stays is told
		const warning =
			before.kind === 'git' && before.url !== next.url
				? await leaveRepository('app', row.id, before)
				: null;
		setAppSource(row.id, next);
		// the mirror of an account's repository is of no use to another address
		if (before.kind === 'git' && before.accountId && before.url !== next.url)
			await removeMirror(row.id, agent);
		if (!next.accountId) await ensureDeployKey(ownApp(row.id));
		return warning ? { warning } : undefined;
	});
}

/** Remote head of the branch against the last commit that was deployed successfully. */
export async function checkAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const source = appSource(row);
	if (source.kind !== 'git') return { kind: 'check', ok: false, error: m.apps_deploy_no_source() };
	const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000));
	let head: string | null;
	try {
		head = await Promise.race([
			remoteHead(agent, {
				user: row.user,
				dir: row.dir,
				source,
				access: accountAccess(source)
			}),
			timeout
		]);
	} catch {
		head = null;
	}
	const deployed = lastOkCommit(row.id, 'app');
	audit(signedIn(event).username, 'apps.check', row.id, undefined, event.getClientAddress());
	return { kind: 'check', ok: true, head, deployed };
}

// ---- deploys -------------------------------------------------------------------------------------

function startAppDeploy(
	event: RequestEvent,
	row: AppRow,
	kind: 'git' | 'rollback',
	releaseDir?: string
): AppOutcome {
	const actor = signedIn(event).username;
	try {
		const job = startDeploy('app', row.id, { kind, actor, releaseDir });
		audit(
			actor,
			`apps.deploy.${kind}`,
			row.id,
			{ job: job.id, releaseDir },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: m.apps_deploy_running(), reason: 'conflict' };
		return { kind, ok: false, error: errText(err) };
	}
}

/** Runs one package.json script of the current release; the form names the script. */
export async function runScriptAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ script: z.string().trim().min(1).max(64) }).strict()
	);
	if (!parsed.data) return invalid('script');
	const script = parsed.data.script;
	const release = currentRoot(row);
	if (!release) return { kind: 'script', ok: false, error: m.apps_scripts_missing() };
	const scripts = await listPackageScripts(release);
	if (!scripts.some((s) => s.name === script))
		return { kind: 'script', ok: false, error: m.apps_scripts_missing() };
	return startAudited(
		event,
		'apps',
		'script',
		row.id,
		() => startScript(row, release, script),
		m.apps_scripts_running(),
		{ script }
	);
}

export function deployAction(event: RequestEvent): AppOutcome {
	requireSudo(event);
	const row = ownApp(event.params.id);
	if (appSource(row).kind !== 'git')
		return { kind: 'git', ok: false, error: m.apps_deploy_no_source() };
	return startAppDeploy(event, row, 'git');
}

export async function rollbackAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ releaseDir: z.string().max(500) }).strict()
	);
	// only a release this app deployed successfully can be switched back to
	const known = parsed.data
		? listDeploySummaries(row.id, 50, undefined, 'app').find(
				(d) =>
					d.status === 'ok' &&
					d.releaseDir === parsed.data.releaseDir &&
					d.releaseDir.startsWith(`${row.dir}/releases/`)
			)
		: undefined;
	if (!known) return invalid('rollback');
	return startAppDeploy(event, row, 'rollback', known.releaseDir!);
}

// ---- release directories ---------------------------------------------------------------------------

const releaseDirSchema = z.object({ releaseDir: z.string().max(500) }).strict();

/**
 * The release folder `current` points at on the disk. The record and the link can differ after a
 * deploy that could not be finished: what the link shows is what runs, and it is never deleted,
 * whatever the record says (audit 2026-12-23). Throws when it cannot be read: then nothing goes.
 */
export async function linkedRelease(
	row: Pick<AppRow, 'dir' | 'currentRelease'>,
	a: Pick<typeof agent, 'call'> = agent
): Promise<string | null> {
	if (fake() && a === agent) return row.currentRelease;
	const { paths } = await a.call('fs.realpath', { paths: [`${row.dir}/current`] });
	const real = paths[0] ?? '';
	return real.startsWith(`${row.dir}/releases/`)
		? real
				.split('/')
				.slice(0, row.dir.split('/').length + 2)
				.join('/')
		: null;
}

/** Removes one release directory and the deploy records that point at it; never the live one. */
export async function deleteReleaseAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(event.request, releaseDirSchema);
	if (!parsed.data) return invalid('deleteRelease');
	const dir = parsed.data.releaseDir;
	const rows = listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app').filter(
		(d) => d.releaseDir === dir
	);
	if (
		!isReleaseDir(row.dir, dir) ||
		dir === row.currentRelease ||
		rows.some((d) => d.status === 'running')
	)
		return invalid('deleteRelease');
	return guarded(event, 'deleteRelease', row.id, async () => {
		if ((await linkedRelease(row)) === dir) throw new Error(m.apps_release_linked());
		await removeReleaseDirs([dir]);
		deleteDeployRows(rows.map((d) => d.id));
		return { releaseDir: dir, records: rows.length };
	});
}

/** Removes every failed deploy of the app together with the directory each attempt left behind. */
export async function deleteFailedReleasesAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'deleteFailedReleases', row.id, async () => {
		const all = listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app');
		const failed = all.filter((d) => d.status === 'failed');
		// a directory a later successful deploy reused (a rollback target) stays
		const keep = new Set(all.filter((d) => d.status !== 'failed').map((d) => d.releaseDir));
		const linked = await linkedRelease(row);
		const dirs = [
			...new Set(
				failed
					.map((d) => d.releaseDir)
					.filter((p): p is string => p !== null && isReleaseDir(row.dir, p))
					.filter((p) => p !== row.currentRelease && p !== linked && !keep.has(p))
			)
		];
		const removed = await removeReleaseDirs(dirs);
		deleteDeployRows(failed.map((d) => d.id));
		return { records: failed.length, dirs: removed };
	});
}

/** Empties what the package managers keep in the folder of the app between deploys. */
export async function clearCacheAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'clearCache', row.id, async () => {
		// a build reads the caches while it fills them
		if (cacheInUse(row)) throw new Error(m.apps_deploy_running());
		return { bytes: await clearCaches(row) };
	});
}

/** Removes the release directories no deploy record points at (interrupted runs' leftovers). */
export async function deleteOrphanDirsAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'deleteOrphanDirs', row.id, async () => {
		const dirs = orphanDirs(
			await listReleaseDirs(row.dir),
			listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app'),
			row.currentRelease
		).filter((d) => isReleaseDir(row.dir, d.path));
		const removed = await removeReleaseDirs(dirs.map((d) => d.path));
		return { dirs: removed };
	});
}

// ---- process, logs, delete -----------------------------------------------------------------------

export async function processAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z
			.object({
				id: z.string().max(64),
				action: z.enum(['restart', 'reload', 'stop', 'start', 'remove'])
			})
			.strict()
	);
	if (!parsed.data) return invalid('process');
	const row = ownApp(parsed.data.id);
	const { action } = parsed.data;
	if (runningJob(deleteJobKind('app', row.id)))
		return { kind: action, ok: false, error: m.apps_delete_running() };
	return guarded(event, action, row.id, async () => {
		// a start or restart applies the saved settings (environment first); without a release, or in
		// the test fake, pm2 restarts what it has
		if ((action === 'restart' || action === 'start') && row.currentRelease && !fake())
			await restartCurrent(row);
		// remove: pm2 forgets the app's processes; files, releases and settings stay, and the next
		// start looks the start file up again
		else if (action === 'remove') {
			await inAppTurn(row.id, async () => {
				await appAction(row, 'delete');
				setProcessExpected(row.id, false);
			});
			// one a backup had stopped and could not start again is not waited for any longer
			void retryPausedNow();
		} else await appAction(row, action === 'start' ? 'restart' : action);
	});
}

/** Moves a folder the app writes into its release under shared/, so deploys keep it. */
export async function persistAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ path: keptPath }).strict());
	if (!parsed.data) return invalid('persist');
	const row = ownApp(event.params.id);
	const { path } = parsed.data;
	// it stops the app, moves a folder and starts it: not under a deploy that does the same
	if (deployRunning('app', row.id))
		return { kind: 'persist', ok: false, error: m.apps_persist_busy() };
	if (runningJob(deleteJobKind('app', row.id)))
		return { kind: 'persist', ok: false, error: m.apps_delete_running() };
	return guarded(event, 'persist', `${row.id}:${path}`, () => persistWrite(row, path));
}

export async function flushAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'flush', row.id, async () => {
		await flushAppLogs(row);
	});
}

export async function deleteAppAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: z.string().max(64) }).strict());
	if (!parsed.data) return invalid('delete');
	const row = ownApp(parsed.data.id);
	// a deploy or a script still writes into the app's folder: deleting under it leaves a half
	if (appWorkRunning(row.id)) return { kind: 'delete', ok: false, error: m.apps_delete_busy() };
	if (runningJob(deleteJobKind('app', row.id)))
		return { kind: 'delete', ok: false, error: m.apps_delete_running() };
	const attached = listSites().some((s) => s.appId === row.id);
	// the files of a big app take minutes: the work goes on as a job the page can follow and stop
	return guarded(event, 'delete', row.id, () =>
		handOver(
			startJob(
				deleteJobKind('app', row.id),
				async (emit, signal) => {
					await dropDeployKey(row);
					await dropHook('app', row.id, appSource(row));
					// before the record goes: a mirror that stays is deleted with the next try
					await removeMirror(row.id, agent);
					await destroyApp(row, undefined, undefined, { emit, signal });
					void retryPausedNow();
					fakeSetProcess(pm2Name(row.id), null);
					// The record is gone; what could not follow it is said, and fails the job with its
					// reason: before, timers and a proxy to the dead port stayed where no page shows them
					const left: string[] = [];
					const follow = (what: string, work: Promise<unknown>): Promise<unknown> =>
						work.catch((err: unknown) => {
							left.push(because(what, err));
							emit(`!! ${because(what, err)}`);
						});
					// the app's scheduled tasks went with its row; their timers go too
					await follow('the timers of its tasks were not removed', syncTasks());
					// attached sites were disabled by the row delete; Caddy must stop proxying to the dead port
					if (attached) await follow('the web server was not reloaded', applyCaddy());
					if (left.length) throw new Error(`the app is removed, but ${left.join('; ')}`);
				},
				{ exclusive: true, cancellable: true }
			)
		)
	);
}

// ---- Node runtimes -------------------------------------------------------------------------------

const versionSchema = z.string().regex(/^v\d+\.\d+\.\d+$/);
const rangeSchema = z
	.string()
	.trim()
	.regex(/^v?\d{1,3}(\.(\d{1,3}|x)){0,2}$/);

const inspectSchema = sourceForm.extend({ rootDir: folderField });

/**
 * Reads the repository of the create form and says what it needs: Node version, variables and
 * the paths that have to outlive a release. Nothing is saved; the form takes the suggestions.
 */
export async function inspectAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, inspectSchema);
	if (!parsed.data)
		return {
			kind: 'inspect',
			ok: false,
			error: parsed.fieldErrors?.rootDir ? m.apps_error_folder() : m.apps_error_invalid()
		};
	const read = readSource(parsed.data);
	if (!read.ok)
		return {
			kind: 'inspect',
			ok: false,
			error: Object.values(read.fieldErrors)[0] ?? m.apps_error_invalid()
		};
	const { source } = read;
	const probed = await probeRepo(
		agent,
		{ ...source, rootDir: parsed.data.rootDir },
		accountAccess(source)
	);
	if (!probed.ok)
		return { kind: 'inspect', ok: true, reason: probed.reason, profile: null, node: null };
	const { profile } = probed;
	let node = null;
	if (profile.node) {
		// the recommended release (nearest supported LTS); one of its line already here is used instead
		// of a download. Without an answer from nodejs.org, the newest installed match is used.
		const range = profile.node.range;
		const pick = await resolveRuntime(range).catch(() => null);
		const major = (v: string) => v.split('.')[0];
		const here = (await listRuntimes().catch(() => []))
			.map((rt) => rt.version)
			.filter((v) => satisfies(v, range) && (!pick?.version || major(v) === major(pick.version)))
			.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
		const version = here ?? pick?.version ?? null;
		node = {
			...profile.node,
			version,
			installed: !!here,
			// not an LTS release: the panel says so before it is installed
			lts: pick ? pick.lts !== null : version !== null && Number(major(version).slice(1)) % 2 === 0
		};
	}
	return { kind: 'inspect', ok: true, reason: null, profile, node };
}

export async function resolveRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ range: rangeSchema }).strict());
	if (!parsed.data) {
		const message = m.apps_runtime_error_range();
		return { kind: 'resolve', ok: false, error: message, fieldErrors: { range: message } };
	}
	try {
		const { version, lts } = await resolveRuntime(parsed.data.range);
		if (!version) {
			const message = m.apps_runtime_error_none({ range: parsed.data.range });
			return { kind: 'resolve', ok: false, error: message, fieldErrors: { range: message } };
		}
		const installed = (await listRuntimes()).some((r) => r.version === version);
		return { kind: 'resolve', ok: true, version, lts, installed };
	} catch (err) {
		return { kind: 'resolve', ok: false, error: errText(err) };
	}
}

export async function installRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ version: versionSchema }).strict());
	if (!parsed.data) return invalid('install');
	const actor = signedIn(event).username;
	try {
		const job = installRuntime(parsed.data.version);
		audit(
			actor,
			'apps.runtime.install',
			parsed.data.version,
			{ job: job.id },
			event.getClientAddress()
		);
		return { kind: 'install', ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return {
				kind: 'install',
				ok: false,
				error: m.apps_runtime_install_running(),
				reason: 'conflict'
			};
		return { kind: 'install', ok: false, error: errText(err) };
	}
}

export async function removeRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ version: versionSchema }).strict());
	if (!parsed.data) return invalid('remove');
	const { version } = parsed.data;
	const using = listApps().filter((a) => a.nodeVersion === version);
	if (using.length > 0)
		return { kind: 'remove', ok: false, error: m.apps_runtime_in_use({ count: using.length }) };
	return guarded(event, 'runtime.remove', version, async () => {
		// what runs on it now counts as well: a record changed without a restart is not a free version
		const names = await runningOn(version);
		if (names.length > 0)
			throw new Error(m.apps_runtime_running({ count: names.length, names: names.join(', ') }));
		await removeRuntime(version);
	});
}
