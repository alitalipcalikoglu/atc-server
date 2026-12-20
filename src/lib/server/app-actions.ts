// Form-action bodies of /apps and /apps/[id]: parse, mutate the `app` row or its process, audit.
// Pages re-export the ones they need; each returns an outcome the FormDialog/enhance wrappers show.
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import {
	appAction,
	fakeSetProcess,
	flushAppLogs,
	installRuntime,
	listRuntimes,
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
	branchName,
	createApp,
	deleteAppRow,
	deleteDeployRows,
	ALL_DEPLOYS,
	destroyApp,
	ensureDeployKey,
	envSchema,
	getApp,
	gitUrl,
	sharedPath,
	listApps,
	lastOkCommit,
	listDeploySummaries,
	parseSharedPaths,
	pm2Name,
	provisionApp,
	recipeStep,
	NODE_ENV_PRESETS,
	nodeEnvValue,
	RESERVED_ENV,
	setAppSource,
	setBackupBeforeDeploy,
	type AppInput,
	type AppRow,
	setStartAfterDeploy,
	updateApp,
	currentRoot
} from '#lib/server/apps.js';
import { parseEnv } from '#lib/server/env-text.js';
import { audit } from '#lib/server/audit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { startAudited } from '#lib/server/action-kit.js';
import { appWorkRunning, listPackageScripts, startScript } from '#lib/server/app-scripts.js';
import { deleteJobKind, startDeploy } from '#lib/server/deploy-jobs.js';
import { appPorts, busyPorts } from '#lib/server/host-ports.js';
import { remoteHead, restartCurrent, splitArgs } from '#lib/server/deploy.js';
import { syncTasks } from '#lib/server/tasks.js';
import { dropHook, removeFromGitHub } from '#lib/server/deploy-hooks.js';
import { parseForm } from '#lib/server/forms.js';
import {
	isReleaseDir,
	listReleaseDirs,
	orphanDirs,
	removeReleaseDirs
} from '#lib/server/release-dirs.js';
import { accountAccess, dropDeployKey, removeMirror } from '#lib/server/git-access.js';
import { getGitAccount, REPO_RE, repoSshUrl } from '#lib/server/git-accounts.js';
import { handOver, JobConflictError, runningJob, startJob } from '#lib/server/jobs.js';
import { probeRepo } from '#lib/server/repo-probe.js';
import { persistWrite } from '#lib/server/release-writes.js';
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
	const s = await status().catch(() => null);
	if (s?.state === 'on') return null;
	if (s?.state === 'unsupported')
		return s.reason === 'container'
			? m.apps_error_disk_limit_container()
			: s.reason === 'xfs'
				? m.apps_error_disk_limit_xfs()
				: m.apps_error_disk_limit_fstype({ fstype: s.fstype });
	return m.apps_error_disk_limit_off();
}

/** Puts a changed limit on the app user; a limit removed while quota is off needs nothing. */
async function applyDiskLimit(user: string, next: number | null, current: number | null) {
	if (next === current) return;
	if (next === null && (await quotaStatus().catch(() => null))?.state !== 'on') return;
	await setDiskLimit(user, next);
}

export type AppOutcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

const errMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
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
	const actor = event.locals.user!.username;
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
		if (err instanceof AppError) {
			const message = fieldMessage[err.field]?.() ?? err.message;
			return { kind, ok: false, error: message, fieldErrors: { [err.field]: message } };
		}
		return { kind, ok: false, error: errMessage(err) };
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

const FORM_FIELDS = new Set([
	'sharedPaths',
	'name',
	'sourceKind',
	'url',
	'branch',
	'accountId',
	'repo',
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
		args: JSON.parse(row.args) as string[],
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

/** `./apps/web/` and `/apps/web` are what people type for `apps/web`. */
const cleanFolder = (text: string): string =>
	text
		.trim()
		.replace(/^(\.?\/)+/, '')
		.replace(/\/+$/, '');

function overlay(raw: Record<string, string>, base: Partial<AppInput>): unknown {
	const instances = num(raw.instances) ?? base.instances ?? 1;
	const input: Record<string, unknown> = { ...base };
	if (raw.name !== undefined) input.name = raw.name;
	if (raw.sourceKind !== undefined)
		input.source =
			raw.sourceKind === 'archive'
				? { kind: 'archive' }
				: raw.sourceKind === 'github'
					? {
							kind: 'git',
							url: REPO_RE.test(raw.repo ?? '') ? repoSshUrl(raw.repo) : '',
							branch: raw.branch ?? '',
							accountId: raw.accountId ?? '',
							repo: raw.repo ?? ''
						}
					: { kind: 'git', url: raw.url ?? '', branch: raw.branch ?? '' };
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
	const result = appInput.safeParse(overlay(raw, {}));
	if (!result.success) return invalid('create', issueErrors(result.error));
	const input = result.data;
	if (input.source.kind === 'git' && input.source.accountId !== undefined) {
		if (!getGitAccount(input.source.accountId))
			return invalid('create', { accountId: m.apps_error_account() });
		if (!REPO_RE.test(input.source.repo ?? ''))
			return invalid('create', { repo: m.apps_error_repo() });
	}
	const diskProblem = await diskLimitProblem(input.diskLimitMb, null);
	if (diskProblem) return invalid('create', { diskLimit: diskProblem });
	let id = '';
	return guarded(event, 'create', input.name, async () => {
		const row = createApp(input, undefined, await busyPorts(appPorts()));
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
	return guarded(event, 'update', row.id, async () => {
		// the limit first: a refused limit leaves the saved settings as they were
		await applyDiskLimit(row.user, next, row.diskLimitMb);
		updateApp(row.id, result.data);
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
	return guarded(event, 'env', row.id, () => {
		updateApp(row.id, { ...inputOf(row), env: env.data, nodeEnv: mode.data });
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
	const parsed = await parseForm(
		event.request,
		z.object({ url: gitUrl, branch: branchName }).strict()
	);
	if (!parsed.data) {
		return {
			kind: 'source',
			ok: false,
			error: m.apps_error_invalid(),
			fieldErrors: Object.fromEntries(
				Object.keys(parsed.fieldErrors).map((k) => [
					k,
					k === 'url' ? m.sites_source_error_url() : m.sites_source_error_branch()
				])
			)
		};
	}
	return guarded(event, 'source', row.id, async () => {
		const before = appSource(row);
		// the account link goes with this source: a webhook the panel added to the old repository goes too
		if (before.kind === 'git' && before.url !== parsed.data.url)
			await removeFromGitHub('app', row.id, before).catch(() => undefined);
		// another branch of the same repository: how it is reached stays as it is
		if (before.kind === 'git' && before.url === parsed.data.url) {
			setAppSource(row.id, { ...before, branch: parsed.data.branch });
			if (!before.accountId) await ensureDeployKey(ownApp(row.id));
			return;
		}
		setAppSource(row.id, {
			kind: 'git',
			url: parsed.data.url,
			branch: parsed.data.branch,
			publicKey: before.kind === 'git' ? before.publicKey : undefined
		});
		await ensureDeployKey(ownApp(row.id));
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
	audit(event.locals.user!.username, 'apps.check', row.id, undefined, event.getClientAddress());
	return { kind: 'check', ok: true, head, deployed };
}

// ---- deploys -------------------------------------------------------------------------------------

function startAppDeploy(
	event: RequestEvent,
	row: AppRow,
	kind: 'git' | 'rollback',
	releaseDir?: string
): AppOutcome {
	const actor = event.locals.user!.username;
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
		if (err instanceof JobConflictError) return { kind, ok: false, error: m.apps_deploy_running() };
		return { kind, ok: false, error: errMessage(err) };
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
		const dirs = [
			...new Set(
				failed
					.map((d) => d.releaseDir)
					.filter((p): p is string => p !== null && isReleaseDir(row.dir, p))
					.filter((p) => p !== row.currentRelease && !keep.has(p))
			)
		];
		const removed = await removeReleaseDirs(dirs);
		deleteDeployRows(failed.map((d) => d.id));
		return { records: failed.length, dirs: removed };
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

const fakeRuntime = () => process.env.ATC_E2E_FAKE_STATS === '1';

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
	return guarded(event, action, row.id, async () => {
		// a start or restart applies the saved settings (environment first); without a release, or in
		// the test fake, pm2 restarts what it has
		if ((action === 'restart' || action === 'start') && row.currentRelease && !fakeRuntime())
			await restartCurrent(row);
		// remove: pm2 forgets the app's processes; files, releases and settings stay, and the next
		// start looks the start file up again
		else if (action === 'remove') await appAction(row, 'delete');
		else await appAction(row, action === 'start' ? 'restart' : action);
	});
}

/** Moves a folder the app writes into its release under shared/, so deploys keep it. */
export async function persistAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ path: sharedPath }).strict());
	if (!parsed.data) return invalid('persist');
	const row = ownApp(event.params.id);
	const { path } = parsed.data;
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
					await destroyApp(row, undefined, undefined, { emit, signal });
					await removeMirror(row.id, agent);
					fakeSetProcess(pm2Name(row.id), null);
					// the app's scheduled tasks went with its row; their timers go too
					await syncTasks().catch(() => undefined);
					// attached sites were disabled by the row delete; Caddy must stop proxying to the dead port
					if (attached) await applyCaddy().catch(() => undefined);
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

const inspectSchema = z
	.object({
		sourceKind: z.enum(['git', 'github']),
		url: z.string().max(500).default(''),
		branch: branchName,
		accountId: z.string().max(64).default(''),
		repo: z.string().max(140).default(''),
		rootDir: z
			.string()
			.max(200)
			.transform(cleanFolder)
			.pipe(z.union([z.literal(''), sharedPath]))
			.default('')
	})
	.strict();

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
	const f = parsed.data;
	const github = f.sourceKind === 'github';
	if (github && (!getGitAccount(f.accountId) || !REPO_RE.test(f.repo)))
		return { kind: 'inspect', ok: false, error: m.apps_error_repo() };
	const url = github ? repoSshUrl(f.repo) : f.url;
	if (!gitUrl.safeParse(url).success)
		return { kind: 'inspect', ok: false, error: m.apps_error_url() };
	const source = github
		? ({ kind: 'git', url, branch: f.branch, accountId: f.accountId, repo: f.repo } as const)
		: ({ kind: 'git', url, branch: f.branch } as const);
	const probed = await probeRepo(agent, { ...source, rootDir: f.rootDir }, accountAccess(source));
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
		return { kind: 'resolve', ok: false, error: errMessage(err) };
	}
}

export async function installRuntimeAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ version: versionSchema }).strict());
	if (!parsed.data) return invalid('install');
	const actor = event.locals.user!.username;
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
			return { kind: 'install', ok: false, error: m.apps_runtime_install_running() };
		return { kind: 'install', ok: false, error: errMessage(err) };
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
		await removeRuntime(version);
	});
}
