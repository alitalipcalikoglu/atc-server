// Form-action bodies of /apps and /apps/[id]: parse, mutate the `app` row or its process, audit.
// Pages re-export the ones they need; each returns an outcome the FormDialog/enhance wrappers show.
import { diskLimitMb, HEALTH_STATUSES_DEFAULT } from '#lib/apps.js';
import { parseEnv } from '#lib/env-text.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import {
	type AppOutcome,
	guarded,
	inputOf,
	invalid,
	issueErrors,
	ownApp
} from '#lib/server/apps/action-outcome.js';
import { pm2Name } from '#lib/server/apps/app-names.js';
import {
	appAction,
	fakeSetProcess,
	flushAppLogs,
	listRuntimes,
	resolveRuntime
} from '#lib/server/apps/app-runtime.js';
import { appWorkRunning } from '#lib/server/apps/app-scripts.js';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import {
	type AppInput,
	appInput,
	appSharedPaths,
	appSource,
	createApp,
	deleteAppRow,
	destroyApp,
	ensureDeployKey,
	envSchema,
	keptPath,
	nodeEnvValue,
	parseSharedPaths,
	provisionApp,
	recipeStep,
	RESERVED_ENV,
	setAppSource,
	setBackupBeforeDeploy,
	setProcessExpected,
	setStartAfterDeploy,
	setZeroDowntime,
	updateApp
} from '#lib/server/apps/apps.js';
import { NODE_ENV_PRESETS } from '#lib/apps.js';
import { dropHook, leaveRepository } from '#lib/server/apps/deploy-hooks.js';
import { deleteJobKind, deployRunning } from '#lib/server/apps/deploy-jobs.js';
import { applyDiskLimit, diskLimitProblem } from '#lib/server/apps/disk-limit.js';
import { persistWrite, unmovedPaths } from '#lib/server/apps/release-writes.js';
import { probeRepo } from '#lib/server/apps/repo-probe.js';
import { restartCurrent } from '#lib/server/apps/restart.js';
import {
	cleanFolder,
	folderField,
	readSource,
	replaceSource,
	SOURCE_FIELDS,
	sourceForm
} from '#lib/server/apps/source-input.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { retryPausedNow } from '#lib/server/backup/backup-pause.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { fake } from '#lib/server/fake.js';
import { accountAccess, dropDeployKey, removeMirror } from '#lib/server/git/git-access.js';
import { appPorts, busyPorts } from '#lib/server/host/host-ports.js';
import { syncAppTasks, syncTasks } from '#lib/server/host/tasks.js';
import { refusedAs } from '#lib/server/platform/action-kit.js';
import { splitArgs } from '#lib/server/platform/argv.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { handOver, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { because } from '#lib/server/platform/retry.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { satisfies } from '#lib/shared/node-range.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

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
	'nodeVersionWas',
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
	// not touched in the form: the first deploy may have pinned one since the page was opened
	if (raw.nodeVersion !== undefined && raw.nodeVersion !== raw.nodeVersionWas)
		input.nodeVersion = raw.nodeVersion || null;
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
		// read again: the looks above take seconds, and what another tab saved meanwhile (variables,
		// steps) was written over with what was there before (audit 2026-12-26)
		const late = appInput.omit({ source: true }).safeParse(overlay(raw, inputOf(ownApp(row.id))));
		updateApp(row.id, late.success ? late.data : result.data);
		await syncAppTasks(row.id);
	});
}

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
		return refusedAs('conflict', action, m.apps_delete_running());
	return guarded(event, action, row.id, async () => {
		// a start or restart applies the saved settings (environment first); without a release pm2
		// restarts what it has
		if ((action === 'restart' || action === 'start') && row.currentRelease) {
			const names = await restartCurrent(row);
			// the table of processes the browser tests see
			if (fake()) for (const name of names) fakeSetProcess(name, 'online');
		}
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
