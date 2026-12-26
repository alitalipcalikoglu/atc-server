// Deploy pipeline for hosted apps: fetch the source into a new release directory (as the app user),
// run the recipe, switch the `current` symlink, (re)start pm2, check health and roll back when it
// fails. Every server action goes through the agent; `deps` can be swapped in tests.
import { ownsProcess, pm2Name } from '#lib/server/app-names.js';
import { errMessage } from '#lib/shared/error-message.js';
import { needRoom } from '#lib/server/room.js';
import { getMaintenance } from '#lib/server/maintenance-settings.js';
import { basename, dirname } from 'node:path';
import { failsAgain } from '#lib/deploy-diagnosis.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { agent as realAgent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import { app, deploy } from '#lib/server/db/schema.js';
import { log as logger } from '#lib/server/log.js';
import { needsShell, splitArgs } from '#lib/server/argv.js';
import { INSTALL_DIR } from '#lib/shared/paths.js';
import { withoutPm2Names } from '#lib/shared/pm2-env.js';
import { answersOnce, releaseChecks } from '#lib/server/deploy-checks.js';
export { healthCheck } from '#lib/server/deploy-checks.js';
import { ENV_KEYS_VAR, envFileStep } from '#lib/server/env-file.js';
import {
	accountAccess,
	dropDeployKey,
	syncMirror,
	type GitAccess
} from '#lib/server/git-access.js';
import { fetchExtras } from '#lib/server/git-fetch.js';
import { databaseSteps, saveDatabases, type DbChange } from '#lib/server/deploy-db.js';
import {
	INSPECT_STEP,
	inspectStep,
	parsePackageScripts,
	processNames,
	resolveStartPlan,
	type StartPlan
} from '#lib/server/start-plan.js';

import { appTurnLater, changeProcess, inAppTurn } from '#lib/server/app-turn.js';
import { retried } from '#lib/server/retry.js';
import { isSetAside, releasePort, reservePort } from '#lib/server/host-ports.js';
import {
	forgetStandby,
	keepStandby,
	keptStandbys,
	routeApp,
	standbyName,
	standbyPort,
	unkeep
} from '#lib/server/standby.js';

export { splitArgs };
import {
	appEnv,
	appRecipe,
	appSharedPaths,
	appSource,
	inRoot,
	releaseRoots,
	releaseOf,
	releaseRoot,
	removeProcesses,
	deleteProcess,
	ownProcessNames,
	getApp,
	setCurrentRelease,
	setProcessExpected,
	startsWithNpm,
	type AppRow,
	type RecipeStep
} from '#lib/server/apps.js';

export const RUNTIMES_DIR = '/opt/atc-server/runtimes';
export const LOG_CAP = 512 * 1024;

import type { AgentLike } from '#lib/server/agent/client.js';
import { rescueScript, sharedSteps, unmovedIn } from '#lib/server/shared-paths.js';
import * as m from '#lib/paraglide/messages.js';
export type { AgentLike };
export type DeployDeps = {
	agent: AgentLike;
	fetch: typeof fetch;
	db: Db;
	now: () => Date;
	arch: string;
	nodeExec: string;
	/**
	 * The Node version an app without a chosen one is given at its deploy (the panel's own at that
	 * moment); null leaves such an app on the panel's Node file.
	 */
	pinNode?: string | null;
	/** How long a started process must stay online before the deploy counts as started (default 3 s). */
	settleMs?: number;
	/** Sends the visitors of the app to a port, or back to its own (null). */
	route: (appId: string, port: number | null) => Promise<void>;
	/** The port the app's stand-in gets, set aside for it. */
	freePort: (appId: string) => Promise<number>;
	/** Closes that port like the app's own (VPN); says what keeps it from being closed. */
	guard: (appId: string, db?: Db) => Promise<string | null>;
	/** What requests on their way are given to end before the process they are with goes. */
	drainMs: number;
	/** Saves the app's databases before the steps run (deploy-db.ts). */
	saveDatabases: typeof saveDatabases;
};
/**
 * An app nobody chose a Node version for ran with the panel's own Node file, which a panel update
 * replaces: the next start or deploy moved the app to another major version unannounced, and
 * modules built for the old one no longer loaded (audit 2026-12-23). Such an app is given the
 * panel's version of this moment as its own, from the copies under runtimes/, and keeps it until
 * someone picks another. Where the copy cannot be had (no way out to the download host) nothing
 * is written and the deploy goes on as it always did.
 */
async function pinnedNode(
	row: AppRow,
	d: DeployDeps,
	emit: (line: string) => void,
	signal?: AbortSignal
): Promise<AppRow> {
	const version = d.pinNode;
	if (row.nodeVersion || !version || !/^v\d+\.\d+\.\d+$/.test(version)) return row;
	const pinned = { ...row, nodeVersion: version };
	try {
		const bin = nodeBinFor(pinned, d.arch, d.nodeExec);
		if (!(await d.agent.call('fs.stat', { path: bin }).catch(() => null))) {
			emit(`-- no Node version is chosen: installing ${version}, the one this app keeps`);
			await d.agent.call('runtime.install', { version }, { timeoutMs: 15 * 60_000, signal });
		}
		d.db.update(app).set({ nodeVersion: version }).where(eq(app.id, row.id)).run();
		emit(`-- Node ${version} is this app's version from now on; panel updates do not change it`);
		return pinned;
	} catch (e) {
		emit(
			`-- Node ${version} could not be installed (${errMessage(e)}): the panel's own Node is used`
		);
		return row;
	}
}

/** `restore`: the files of `releaseDir` came out of a backup; everything else runs as in a deploy. */
/** `resume`: the files are ready, only the start was missing (see deploy-recovery.ts). */
export type DeployKind = 'git' | 'archive' | 'rollback' | 'restore' | 'resume';
export type DeployOptions = {
	kind: DeployKind;
	actor: string;
	/** archive: an archive already uploaded (deploy-jobs.ts says where they wait). */
	archivePath?: string;
	/** rollback, restore: the release directory to start. */
	releaseDir?: string;
	/** Root folder of `releaseDir`, for one this server has no deploy record of. */
	rootDir?: string;
	/** Puts the release in place without starting it: the app was stopped. */
	leaveStopped?: boolean;
	/** The run that puts a cut deploy right: what it cannot do it reports itself. */
	recovery?: boolean;
	emit?: (line: string) => void;
	/** Ends the deploy; what it changed by then is put back first. */
	signal?: AbortSignal;
};
/** What a deploy left for later: it could not go back because the agent was away. */
export type Unfinished = {
	releaseDir: string;
	previous: string | null;
	wasRunning: boolean;
};
export type DeployOutcome = {
	/** Set when the going back could not be done for want of the agent: put right once it answers. */
	unfinished?: Unfinished;
	id: number;
	/** `failed`: the live release was never touched, or could not be brought back (`error` says). */
	status: 'ok' | 'failed' | 'rolled_back' | 'cancelled';
	releaseDir: string | null;
	commit: string | null;
	error: string | null;
	/** pm2 process names the deploy (or its rollback) started; static sites have none. */
	processNames?: string[];
};

export function nodeBinFor(
	row: Pick<AppRow, 'nodeVersion'>,
	arch = process.arch === 'arm64' ? 'arm64' : 'x64',
	fallback = process.execPath
): string {
	return row.nodeVersion
		? `${RUNTIMES_DIR}/node-${row.nodeVersion}-linux-${arch}/bin/node`
		: fallback;
}

export type JobStep = {
	name: string;
	cmd: string;
	args: string[];
	cwd?: string;
	timeoutMs: number;
	okCodes: number[];
};

export { INSTALL_DIR };

/** PATH additions for an app: its own Node first, then pnpm, yarn and bun (install/pm-bin). */
export const appPath = (nodeBin: string): string[] => [dirname(nodeBin), `${INSTALL_DIR}/pm-bin`];

/** Sets `pm`: `packageManager` in package.json when its name is known, else the lock file, else npm. */
const DETECT_PM = [
	`pm=$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"\\([a-z]*\\)@.*/\\1/p' package.json 2>/dev/null | head -n 1)`,
	'case "$pm" in npm|pnpm|yarn|bun) ;; *)',
	'  if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then pm=npm',
	'  elif [ -f pnpm-lock.yaml ]; then pm=pnpm',
	'  elif [ -f yarn.lock ]; then pm=yarn',
	'  elif [ -f bun.lock ] || [ -f bun.lockb ]; then pm=bun',
	'  else pm=npm; fi;;',
	'esac'
];

/**
 * The install step of any project. `npm ci` refuses a project without a lock file, so that one gets
 * `npm install`; a pnpm, yarn or bun project is installed with its own tool, dev packages included.
 */
const INSTALL_SCRIPT = [
	...DETECT_PM,
	'[ "$pm" = npm ] || echo "this project uses $pm: installing with $pm instead of npm"',
	'case "$pm" in',
	'pnpm) if [ -f pnpm-lock.yaml ]; then exec pnpm install --frozen-lockfile --no-prod; fi; exec pnpm install --no-frozen-lockfile --no-prod;;',
	'yarn) if [ -f yarn.lock ] && ! grep -q "^__metadata:" yarn.lock; then exec yarn install --frozen-lockfile --production=false; fi',
	'  if [ -f yarn.lock ]; then exec yarn install --immutable; fi; exec yarn install;;',
	'bun) if [ -f bun.lock ] || [ -f bun.lockb ]; then exec bun install --frozen-lockfile; fi; exec bun install;;',
	'esac',
	'if [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then exec npm ci "$@"; fi',
	'echo "no package-lock.json: running npm install instead of npm ci"',
	'exec npm install --no-audit --no-fund "$@"'
].join('\n');

/** `npm prune` would take apart a node_modules that another tool laid out. */
const PRUNE_SCRIPT = [
	...DETECT_PM,
	'if [ "$pm" != npm ]; then echo "this project uses $pm: dev packages are kept"; exit 0; fi',
	'exec npm prune "$@"'
].join('\n');

/** The default steps suit every project: one without a package.json has nothing for npm to do. */
const NEEDS_PACKAGE =
	'[ -f package.json ] || { echo "no package.json in this folder: skipped"; exit 0; }';
/**
 * A package of a workspace is installed from the top of the workspace, where its lock file is. The
 * search ends at the release: what lies above it is not the project's.
 */
const TO_WORKSPACE = [
	'if [ ! -f package-lock.json ] && [ ! -f npm-shrinkwrap.json ] && [ ! -f pnpm-lock.yaml ] && [ ! -f yarn.lock ] && [ ! -f bun.lock ] && [ ! -f bun.lockb ]; then',
	'  d=$PWD',
	'  while [ "$d" != / ] && [ "$(basename "$(dirname "$d")")" != releases ]; do',
	'    d=$(dirname "$d")',
	'    if [ -f "$d/pnpm-workspace.yaml" ] || grep -q \'"workspaces"\' "$d/package.json" 2>/dev/null; then',
	'      echo "part of a workspace: working in its top folder"; cd "$d"; break',
	'    fi',
	'  done',
	'fi'
].join('\n');
const NPM_SCRIPTS: Record<string, string> = {
	ci: [NEEDS_PACKAGE, TO_WORKSPACE, INSTALL_SCRIPT].join('\n'),
	prune: [NEEDS_PACKAGE, TO_WORKSPACE, PRUNE_SCRIPT].join('\n'),
	run: ['case " $* " in *" --if-present "*) ', NEEDS_PACKAGE, ';; esac', 'exec npm run "$@"'].join(
		'\n'
	)
};

const stepRuns = (r: RecipeStep): boolean => r.enabled !== false;

export function recipeToSteps(recipe: RecipeStep[], cwd: string): JobStep[] {
	return recipe.filter(stepRuns).map((r) => {
		if (needsShell(r.command))
			return {
				name: r.name,
				cwd,
				timeoutMs: r.timeoutMs,
				okCodes: [0],
				cmd: 'bash',
				args: ['-c', r.command]
			};
		const [cmd, ...args] = splitArgs(r.command);
		if (!cmd) throw new Error(`recipe step ${r.name}: empty command`);
		const step = { name: r.name, cwd, timeoutMs: r.timeoutMs, okCodes: [0] };
		const script = cmd === 'npm' ? NPM_SCRIPTS[args[0]] : undefined;
		if (script)
			return { ...step, cmd: 'bash', args: ['-c', script, `npm-${args[0]}`, ...args.slice(1)] };
		return { ...step, cmd, args };
	});
}

/**
 * The name of a new release: the time, and always after the newest release known. A clock that
 * was set back would give a name that sorts before the others: the oldest by name, and the first
 * to be pruned, right after it went live.
 */
export function nextReleaseName(now: Date, newest: string | null | undefined): string {
	const name = releaseName(now);
	const last = newest ? basename(newest) : '';
	const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)$/.exec(last);
	if (!m || name > last) return name;
	const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
		number,
		number,
		number,
		number,
		number,
		number
	];
	return releaseName(new Date(Date.UTC(y, mo - 1, d, h, mi, s + 1)));
}
/** The release folder with the newest name any deploy of the target is known by. */
export function newestRelease(kind: 'app' | 'site', id: string, db: Db = getDb()): string | null {
	const row = db
		.select({ dir: deploy.releaseDir })
		.from(deploy)
		.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, id), isNotNull(deploy.releaseDir)))
		.orderBy(desc(deploy.releaseDir))
		.limit(1)
		.get();
	return row?.dir ?? null;
}

/** The later of two release folders by name. */
export const latest = (a: string | null, b: string | null): string | null =>
	!a ? b : !b ? a : basename(a) > basename(b) ? a : b;

export const releaseName = (d: Date) =>
	d
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, '')
		.replace('T', '-');

/** A failed build is tried this many times in all (a font or package host that did not answer). */
export const BUILD_TRIES = 3;
/** The pause before the next try (tests shorten it). */
export const buildRetry = { ms: 5000 };

export type StepRunner = (
	lockSuffix: string,
	steps: JobStep[],
	env?: Record<string, string>
) => Promise<string | null>;

/** Runs job steps as a unix user, streaming lines to `emit`; resolves with the `commit`/`inspect` step's output. */
export function makeStepRunner(ctx: {
	agent: AgentLike;
	user: string;
	dir: string;
	env?: Record<string, string>;
	path?: string[];
	emit: (line: string) => void;
	signal?: AbortSignal;
}): StepRunner {
	const run = async (
		lockSuffix: string,
		steps: JobStep[],
		env: Record<string, string>,
		tries: number
	): Promise<string | null> => {
		if (steps.length === 0) return null;
		let commitLine: string | null = null;
		/** The end of what the build wrote: whether another try can end differently is read there. */
		const built: string[] = [];
		const r = await ctx.agent.call(
			'job.runSteps',
			{
				lockKey: `${ctx.dir}:${lockSuffix}`,
				user: ctx.user,
				cwd: ctx.dir,
				env: { ...(ctx.env ?? {}), ...env },
				path: ctx.path ?? [],
				steps,
				stopOnError: true,
				// a log for people: what a step writes faster than it is kept is left out and counted
				output: 'log'
			},
			{
				timeoutMs: steps.reduce((a, s) => a + s.timeoutMs, 60_000),
				signal: ctx.signal,
				onEvent: (event, data) => {
					if (event === 'log') {
						const l = data as { step: string; stream: string; line: string };
						ctx.emit(l.stream === 'sys' ? l.line : `[${l.step}] ${l.line}`);
						if (l.step === 'build' && l.stream !== 'sys') {
							built.push(l.line);
							if (built.length > 400) built.shift();
						}
						if ((l.step === 'commit' || l.step === INSPECT_STEP) && l.stream === 'out')
							commitLine = (commitLine ?? '') + l.line.trim();
					} else if (event === 'progress') {
						const p = data as { step: string; status: string; code?: number | null; ms?: number };
						if (p.status !== 'running')
							ctx.emit(
								`-- ${p.step}: ${p.status}${p.code != null ? ` (exit ${p.code}, ${Math.round((p.ms ?? 0) / 1000)} s)` : ''}`
							);
					}
				}
			}
		);
		if (!r.ok) {
			const failed = r.steps.find((s) => s.status !== 'ok' && s.status !== 'skipped');
			// a build that failed (not one that timed out or was stopped) is tried again from there
			const at = steps.findIndex((s) => s.name === failed?.name);
			if (
				failed?.name === 'build' &&
				failed.status === 'failed' &&
				tries < BUILD_TRIES &&
				!ctx.signal?.aborted &&
				at >= 0 &&
				!failsAgain(built.join('\n'))
			) {
				ctx.emit(
					m.deploy_build_retry({
						seconds: buildRetry.ms / 1000,
						attempt: tries + 1,
						total: BUILD_TRIES
					})
				);
				await new Promise((res) => setTimeout(res, buildRetry.ms));
				const rest = await run(lockSuffix, steps.slice(at), env, tries + 1);
				return commitLine ?? rest;
			}
			throw new Error(`step "${failed?.name ?? '?'}" ${failed?.status ?? 'failed'}`);
		}
		return commitLine;
	};
	return (lockSuffix, steps, env = {}) => run(lockSuffix, steps, env, 1);
}

/** Atomic `current` switch: link to a temp name, then rename over the old symlink. */
export function switchSteps(dir: string, releaseDir: string): JobStep[] {
	return [
		{
			name: 'link',
			cmd: 'ln',
			args: ['-sfn', releaseDir, `${dir}/current.new`],
			timeoutMs: 10_000,
			okCodes: [0]
		},
		{
			name: 'swap',
			cmd: 'mv',
			args: ['-T', `${dir}/current.new`, `${dir}/current`],
			timeoutMs: 10_000,
			okCodes: [0]
		}
	];
}

/** Shallow clone of one branch into the release dir, then its commit id (step `commit`). */
export function cloneSteps(source: { url: string; branch: string }, releaseDir: string): JobStep[] {
	return [
		{
			name: 'clone',
			cmd: 'git',
			args: [
				'clone',
				'--depth',
				'50',
				'--branch',
				source.branch,
				'--single-branch',
				'--',
				source.url,
				releaseDir
			],
			timeoutMs: 600_000,
			okCodes: [0]
		},
		{
			name: 'commit',
			cmd: 'git',
			args: ['-C', releaseDir, 'rev-parse', 'HEAD'],
			timeoutMs: 10_000,
			okCodes: [0]
		}
	];
}

export const gitSshCommand = (dir: string) =>
	`ssh -i ${dir}/shared/.ssh/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${dir}/shared/.ssh/known_hosts`;

/** Parses `git ls-remote` output: the commit of the first ref line. */
export function parseLsRemote(text: string): string | null {
	const m = /^([0-9a-f]{40})\s/m.exec(text);
	return m ? m[1] : null;
}

/**
 * The remote branch head, fetched as the deploy user with the deploy key. Used to show
 * "N commits behind" is impossible without a clone; the panel compares the hash with the last
 * deployed commit instead ("up to date" / "new commits").
 */
export async function remoteHead(
	agent: AgentLike,
	ctx: {
		user: string;
		dir: string;
		source: { url: string; branch: string };
		access?: GitAccess | null;
	}
): Promise<string | null> {
	let out = '';
	const r = await agent.call(
		'job.runSteps',
		{
			lockKey: `${ctx.dir}:ls-remote`,
			user: ctx.access?.user ?? ctx.user,
			// the token holder never runs git inside a directory the app controls
			cwd: ctx.access ? '/' : ctx.dir,
			env: ctx.access?.env ?? {
				GIT_SSH_COMMAND: gitSshCommand(ctx.dir),
				GIT_TERMINAL_PROMPT: '0'
			},
			path: [],
			steps: [
				{
					name: 'ls-remote',
					cmd: 'git',
					args: [
						'ls-remote',
						'--heads',
						'--',
						ctx.access?.url ?? ctx.source.url,
						ctx.source.branch
					],
					timeoutMs: 30_000,
					okCodes: [0]
				}
			],
			stopOnError: true,
			output: 'all'
		},
		{
			timeoutMs: 45_000,
			onEvent: (event, data) => {
				if (event !== 'log') return;
				const l = data as { stream: string; line: string };
				if (l.stream === 'out') out += l.line + '\n';
			}
		}
	);
	if (!r.ok) return null;
	return parseLsRemote(out);
}

/**
 * Keeps the newest `keep` release directories (run with cwd = the app/site dir); never fewer than the
 * live one and the one before it. What failed deploys left goes first: it is nothing to go back to
 * and would push good releases out. With `kept`, a release that goes hands over what it still held
 * of its own at a kept path (see `rescueScript`); one whose files cannot be moved stays.
 */
export function pruneStep(
	keep: number,
	failed: readonly string[] = [],
	kept?: { paths: readonly string[]; roots: readonly string[] },
	protect: readonly (string | null | undefined)[] = []
): JobStep {
	// by name, whatever their place in the order: the release that is live and the one it replaced.
	// The order alone removed the last good release after a going back, and the live one on a
	// server whose clock had been set back (audit 2026-12-23).
	const names = [...new Set(protect.map((p) => (p ? basename(p) : '')))].filter((n) =>
		/^[A-Za-z0-9._-]+$/.test(n)
	);
	const spare = names.length
		? ` | grep -vxF ${names.map((n) => `-e 'releases/${n}/'`).join(' ')}`
		: '';
	const old = `ls -1d releases/*/ 2>/dev/null | sort | head -n -${Math.max(2, keep)}${spare}`;
	const script = kept?.paths.length
		? [
				rescueScript(kept.paths, kept.roots),
				'[ $# -eq 0 ] || rm -rf -- "$@"',
				`${old} | while IFS= read -r d; do`,
				'  d="${d%/}"',
				'  if save "$d"; then rm -rf "$d"; else echo "!! $d stays: what it holds could not be moved"; fi',
				'done'
			].join('\n')
		: `[ $# -eq 0 ] || rm -rf -- "$@"; ${old} | xargs -r rm -rf`;
	return {
		name: 'prune',
		cmd: 'bash',
		args: ['-c', script, 'prune', ...failed.map((name) => `releases/${name}`)],
		timeoutMs: 120_000,
		okCodes: [0]
	};
}

/**
 * Whether a release folder is what a deploy fetched that never became a good release, and nothing
 * else (`rows`: every deploy known for the folder). A going back, a restore and the putting right of
 * a cut deploy work in a release that ran before: when one of them fails, the folder is still that
 * release. A folder no deploy is known for is nobody's to remove.
 */
export function neverGood(rows: readonly { kind: string; status: string }[]): boolean {
	return (
		rows.length > 0 &&
		rows.every((r) => r.status !== 'ok' && (r.kind === 'git' || r.kind === 'archive'))
	);
}

/** Release folders failed deploys fetched and nothing ever ran from; the live one is never among them. */
export function failedReleases(
	targetKind: 'app' | 'site',
	targetId: string,
	live: string | null,
	db: Db
): string[] {
	const rows = db
		.select({ dir: deploy.releaseDir, status: deploy.status, kind: deploy.kind })
		.from(deploy)
		.where(and(eq(deploy.targetKind, targetKind), eq(deploy.targetId, targetId)))
		.all();
	const byDir = new Map<string, typeof rows>();
	for (const r of rows) if (r.dir !== null) byDir.set(r.dir, [...(byDir.get(r.dir) ?? []), r]);
	return [...byDir]
		.filter(([d, of]) => d !== live && neverGood(of) && of.every((r) => r.status !== 'running'))
		.map(([d]) => basename(d))
		.filter((name) => /^[\w.-]+$/.test(name) && !/^\.+$/.test(name));
}

/** Generates an ed25519 deploy key under <dir>/shared/.ssh as `user`; returns the public key line. */
export async function generateDeployKey(
	agent: AgentLike,
	user: string,
	dir: string
): Promise<string> {
	const keyPath = `${dir}/shared/.ssh/deploy_key`;
	const r = await agent.call(
		'job.runSteps',
		{
			lockKey: `${dir}:key`,
			user,
			cwd: dir,
			env: {},
			path: [],
			steps: [
				{
					name: 'keygen',
					cmd: 'ssh-keygen',
					args: ['-q', '-t', 'ed25519', '-N', '', '-C', `${user}@atc-server`, '-f', keyPath],
					okCodes: [0],
					timeoutMs: 30_000
				}
			],
			stopOnError: true,
			output: 'all'
		},
		{ timeoutMs: 60_000 }
	);
	if (!r.ok) throw new Error('ssh-keygen failed');
	return (await agent.call('fs.read', { path: `${keyPath}.pub`, maxBytes: 4096 })).content.trim();
}

/** Pulls an uploaded archive into the release dir and hands it to `user`. */
export async function extractArchive(
	agent: AgentLike,
	archivePath: string,
	releaseDir: string,
	user: string,
	emit: (l: string) => void,
	signal?: AbortSignal
): Promise<void> {
	emit(`-- extract ${archivePath}`);
	const r = await agent.call(
		'fs.extract',
		{ archive: archivePath, dest: releaseDir, stripTop: true },
		{
			timeoutMs: 1_800_000,
			signal,
			onEvent: (e, data) => e === 'log' && emit(String((data as { line: string }).line))
		}
	);
	emit(`-- extracted ${r.entries} entries`);
	await agent.call(
		'fs.chown',
		{ path: releaseDir, user, group: user, recursive: true },
		{ timeoutMs: 300_000 }
	);
	await agent.call('fs.delete', { paths: [archivePath], recursive: false }).catch(() => undefined);
}

/**
 * Starts every entry of a release's plan with the app's current settings (environment, start file,
 * memory limit, instances) and drops processes of the app that the plan no longer has. A deploy
 * ends with it; a restart from the panel runs it on the current release.
 */
export function makeStarter(
	row: AppRow,
	agent: AgentLike,
	nodeBin: string,
	runSteps: StepRunner,
	emit: (line: string) => void,
	rootOf: (releaseDir: string) => string,
	db?: Db,
	/** Starts the release as the app's stand-in on this port instead (standby.ts). */
	standby?: number
): (dir: string) => Promise<string[]> {
	const baseEnv = { NODE_ENV: row.nodeEnv, PORT: String(standby ?? row.port) };
	const base = pm2Name(row.id);
	const planAgent = {
		exists: (path: string) =>
			agent.call('fs.stat', { path }).then(
				() => true,
				() => false
			),
		read: (path: string) =>
			agent.call('fs.read', { path, maxBytes: 256 * 1024 }).then((r) => r.content),
		inspect: (file: string) =>
			runSteps(INSPECT_STEP, [{ ...inspectStep(file), cwd: dirname(file) }])
	};
	return async (dir: string): Promise<string[]> => {
		const root = rootOf(dir);
		const plan: StartPlan = await resolveStartPlan(
			row,
			inRoot(dir, root),
			nodeBin,
			planAgent,
			`${INSTALL_DIR}/static-server.mjs`
		);
		const [only] = plan.entries;
		if (standby !== undefined && (plan.entries.length !== 1 || only.cron || !only.autorestart)) {
			emit('-- several or scheduled processes: started in place, not beside the live release');
			return [];
		}
		const names = standby === undefined ? processNames(base, plan) : [standbyName(row.id)];
		emit(
			`-- start: ${
				plan.kind === 'script'
					? row.script
					: plan.kind === 'command'
						? row.startCommand
						: `${plan.file} (${plan.entries.map((e) => e.name).join(', ')})`
			}`
		);
		if (plan.single && row.execMode === 'cluster')
			emit(
				'-- started through npm or a command: instances are not applied; set the start file in the app settings'
			);
		// a process the new release no longer has must go: left in pm2 it runs the old code on.
		// Neither the list nor a removal is taken on trust.
		// The stand-in stays while the visitors are with it; one a cut deploy left behind goes here.
		const kept = (n: string): boolean =>
			names.includes(n) || (n === standbyName(row.id) && standbyPort(row.id) !== undefined);
		if (standby === undefined)
			for (const stale of (await ownProcessNames(row.id, agent)).filter((n) => !kept(n))) {
				emit(`-- removing ${stale}`);
				await deleteProcess(stale, agent);
			}
		const userEnv = appEnv(row);
		const taken = new Set(
			[userEnv, ...plan.entries.map((e) => e.env)].flatMap((e) => withoutPm2Names(e).dropped)
		);
		if (taken.size) emit(`-- not passed on, pm2 uses these names: ${[...taken].join(', ')}`);
		for (const entry of plan.entries)
			for (const note of entry.notes ?? []) emit(`-- ${entry.name}: ${note}`);
		for (const [i, entry] of plan.entries.entries()) {
			// `current` still leads to the live release while the stand-in starts
			const home = inRoot(standby === undefined ? `${row.dir}/current` : dir, root);
			const cwd = entry.cwd ? `${home}/${entry.cwd}` : home;
			await changeProcess(agent, 'pm2.start', {
				name: names[i],
				script: entry.script.startsWith('/') ? entry.script : `${cwd}/${entry.script}`,
				cwd,
				user: row.user,
				interpreter: entry.interpreter === 'none' ? 'none' : nodeBin,
				args: entry.args,
				nodeArgs: entry.nodeArgs,
				// the panel's values are this server's own: they win over the repository's defaults
				env: {
					PATH: [
						// as in a package.json script: the project's own tools by their name
						...(plan.kind === 'command' ? [`${cwd}/node_modules/.bin`] : []),
						...appPath(nodeBin),
						'/usr/local/bin:/usr/bin:/bin'
					].join(':'),
					...baseEnv,
					...entry.env,
					...userEnv,
					...(standby === undefined ? {} : { PORT: String(standby) })
				},
				instances: entry.instances,
				execMode: entry.execMode,
				...(entry.maxMemory ? { maxMemoryRestart: entry.maxMemory } : {}),
				logDir: `${row.dir}/logs`,
				...(standby !== undefined
					? { logName: 'atc-standby' }
					: plan.kind === 'ecosystem'
						? { logName: entry.name }
						: {}),
				killTimeoutMs: 5000,
				autorestart: entry.autorestart,
				...(entry.restart && Object.keys(entry.restart).length ? { restart: entry.restart } : {}),
				...(entry.cron ? { cronRestart: entry.cron } : {}),
				replace: true
			});
		}
		// from here on pm2 is meant to hold them: missing later, the app is lost, not stopped
		if (standby === undefined) setProcessExpected(row.id, true, db);
		return names;
	};
}

/**
 * Starts the current release again with the app's current settings: what a deploy's last step does,
 * without fetching, installing or building. Saved environment changes reach the process this way;
 * a plain `pm2 restart` would keep the environment it was first started with.
 */
export const restartCurrent = (row: AppRow, deps: RestartDeps = {}): Promise<string[]> =>
	inAppTurn(row.id, () => {
		// read once its turn has come: a deploy it waited for may have changed the release
		const now = getApp(row.id, deps.db);
		if (!now) throw new Error('the app is gone');
		return restartNow(now, deps);
	});

type RestartDeps = Partial<
	Pick<DeployDeps, 'agent' | 'arch' | 'nodeExec' | 'db' | 'route' | 'drainMs' | 'guard' | 'fetch'>
>;

async function restartNow(row: AppRow, deps: RestartDeps): Promise<string[]> {
	if (!row.currentRelease) throw new Error('the app has no release yet: deploy it first');
	const agent = deps.agent ?? realAgent;
	const nodeBin = nodeBinFor(
		row,
		deps.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64'),
		deps.nodeExec ?? process.execPath
	);
	const emit = (line: string) => logger.debug({ app: row.id, line }, 'restart');
	const runSteps = makeStepRunner({
		agent,
		user: row.user,
		dir: row.dir,
		env: { NODE_ENV: row.nodeEnv, PORT: String(row.port) },
		path: appPath(nodeBin),
		emit
	});
	// a program that reads `.env` itself got back a variable that was deleted since the deploy (audit
	// 2026-12-26). It must start all the same when the file cannot be written
	const env = appEnv(row);
	await runSteps(
		'env',
		[
			envFileStep(
				nodeBin,
				inRoot(row.currentRelease, releaseRoot(row, row.currentRelease, deps.db))
			)
		],
		{
			...env,
			[ENV_KEYS_VAR]: Object.keys(env).join(',')
		}
	).catch((err: unknown) => logger.warn({ err, app: row.id }, '.env not written at a restart'));
	// a stand-in that has the visitors keeps them until the app answers on its own port
	const beside = standbyPort(row.id) !== undefined;
	const names = await makeStarter(
		row,
		agent,
		nodeBin,
		runSteps,
		emit,
		(dir) => releaseRoot(row, dir, deps.db),
		deps.db
	)(row.currentRelease);
	if (beside) {
		const f = deps.fetch ?? globalThis.fetch;
		const until = Date.now() + row.healthTimeoutMs;
		let works = await answersOnce(row, f, agent);
		while (!works && Date.now() < until) {
			await new Promise((r) => setTimeout(r, 200));
			works = await answersOnce(row, f, agent);
		}
		if (works) await endStandby(row.id, { ...standbyDefaults, ...deps, agent }, emit);
		else throw new Error('the app does not answer; the visitors stay with the stand-in');
	}
	await agent.call('pm2.save', {}, { timeoutMs: 15_000 });
	return names;
}

/**
 * A deploy that works in a release that is there already (going back, a restore, the putting right
 * of a cut deploy) needs that folder: a release the pruning removed kept its "ok" record, the
 * shared step made the folder anew, `current` went to an empty folder and the running process was
 * replaced before anything failed (audit 2026-12-23). Nothing is touched when it is missing.
 */
/** Whether the agent answers at all (a folder that is missing is an answer too). */
const agentThere = (a: AgentLike, dir: string): Promise<boolean> =>
	a.call('fs.stat', { path: dir }).then(
		() => true,
		(e: unknown) => e instanceof AgentError && e.code === 'not_found'
	);

export async function needRelease(
	opts: Pick<DeployOptions, 'kind' | 'releaseDir'>,
	agent: AgentLike
): Promise<void> {
	if (opts.kind === 'git' || opts.kind === 'archive' || !opts.releaseDir) return;
	const st = (await agent.call('fs.stat', { path: opts.releaseDir }).catch(() => null)) as {
		type?: string;
	} | null;
	if (st === null || (st.type !== undefined && st.type !== 'dir'))
		throw new Error(`the release folder ${opts.releaseDir} is no longer on the disk`);
}

type StepContext = {
	row: AppRow;
	opts: DeployOptions;
	d: DeployDeps;
	emit: (line: string) => void;
	runSteps: StepRunner;
	nodeBin: string;
	baseEnv: Record<string, string>;
};

/**
 * Puts the files of the release in its folder. `onCommit`: told as soon as it is known, so that the
 * record names the commit of a deploy whose extras could not be fetched.
 */
async function fetchRelease(
	{ row, opts, d, emit, runSteps }: StepContext,
	releaseDir: string,
	onCommit: (commit: string | null) => void
): Promise<void> {
	const source = appSource(row);
	if (opts.kind === 'git') {
		if (source.kind !== 'git') throw new Error('app has no git source');
		const access = accountAccess(source, d.db);
		const gitEnv = access
			? await syncMirror(
					row,
					access,
					source.branch,
					d.agent,
					(user, dir) => makeStepRunner({ agent: d.agent, user, dir, emit, signal: opts.signal }),
					emit
				)
			: { GIT_SSH_COMMAND: gitSshCommand(row.dir) };
		const from = { url: access?.url ?? source.url, branch: source.branch };
		onCommit(await runSteps('deploy', cloneSteps(from, releaseDir), gitEnv));
		await fetchExtras(d.agent, runSteps, releaseDir, gitEnv, emit);
	} else if (opts.kind === 'archive') {
		if (!opts.archivePath) throw new Error('archive path missing');
		await extractArchive(d.agent, opts.archivePath, releaseDir, row.user, emit, opts.signal);
	} else {
		emit(`-- ${opts.kind} to ${releaseDir}`);
	}
}

/**
 * Links the kept paths of the app into the release. `previous`: the app's folder in the release
 * that runs now, null when there is none or it is this one.
 */
async function keepShared(
	{ row, opts, d, emit, nodeBin, baseEnv }: StepContext,
	saved: AppRow,
	{ release, work, previous }: { release: string; work: string; previous: string | null }
): Promise<void> {
	// before the recipe: its migrations and seeds must reach the kept database, not a copy
	const fetched = opts.kind === 'git' || opts.kind === 'archive';
	const unmoved: string[] = [];
	await makeStepRunner({
		agent: d.agent,
		user: row.user,
		dir: row.dir,
		env: baseEnv,
		path: appPath(nodeBin),
		emit: (line) => {
			const path = unmovedIn(line);
			if (path !== null) unmoved.push(path);
			emit(line);
		},
		signal: opts.signal
	})(
		'shared',
		sharedSteps(row.dir, work, appSharedPaths(saved), {
			mode: fetched ? 'fresh' : 'back',
			release: basename(release),
			// a restore puts back what the backup held: what is there now goes on purpose
			live: opts.kind === 'restore' ? null : previous
		})
	).catch((e: unknown) => {
		if (unmoved.length === 0) throw e;
		throw new Error(
			`${unmoved.join(', ')}: files of the app are still inside the running release; make the path persistent on the overview of the app first, then deploy again`
		);
	});
}

/** Saves the databases the recipe may change, writes down that it does, and runs the recipe. */
async function runRecipe(
	{ row, opts, d, emit, runSteps }: StepContext,
	{
		deployId,
		release,
		work,
		env
	}: { deployId: number; release: string; work: string; env: Record<string, string> }
): Promise<void> {
	const recipe = appRecipe(row);
	const scripts = await d.agent
		.call('fs.read', { path: `${work}/package.json`, maxBytes: 256 * 1024 })
		.then((r) => parsePackageScripts(r.content))
		.catch(() => []);
	const steps = databaseSteps(recipe, scripts, startsWithNpm(row));
	const saved = row.backupBeforeDeploy
		? await d.saveDatabases(row, {
				agent: d.agent,
				db: d.db,
				release,
				emit,
				signal: opts.signal
			})
		: { dumps: [], files: [], folder: null };
	if (steps.length > 0 || saved.dumps.length + saved.files.length > 0) {
		if (steps.length > 0) emit(`-- changes a database: ${steps.join(', ')}`);
		const change: DbChange = { steps, ...saved };
		d.db
			.update(deploy)
			.set({ dbChange: JSON.stringify(change) })
			.where(eq(deploy.id, deployId))
			.run();
	}
	for (const r of recipe) if (!stepRuns(r)) emit(`-- ${r.name}: switched off, skipped`);
	await runSteps('deploy', recipeToSteps(recipe, work), env);
}

export type StandbyDeps = Pick<DeployDeps, 'agent' | 'route' | 'drainMs' | 'guard'> & { db?: Db };
export const standbyDefaults: Pick<DeployDeps, 'route' | 'drainMs' | 'guard'> = {
	route: (appId, port) =>
		routeApp(appId, port, async () =>
			// the port rules of the VPN are set by `guard`, before anything listens there
			(await import('#lib/server/sites.js')).applyCaddy(undefined, undefined, { vpn: false })
		),
	guard: async (appId, db) => (await import('#lib/server/vpn/apply.js')).guardStandby(appId, db),
	drainMs: 5000
};

/**
 * Takes the process away; its port is free, and its rules go, once it is really gone. False when it
 * may be there still: the port stays set aside, and standby-tend.ts tries again.
 */
export async function removeStandby(
	id: string,
	d: StandbyDeps,
	emit: (line: string) => void
): Promise<boolean> {
	try {
		await deleteProcess(standbyName(id), d.agent);
	} catch (e) {
		emit(`!! ${errMessage(e)}`);
		return false;
	}
	forgetStandby(id, d.db);
	const left = await d.guard(id, d.db);
	if (left) emit(`-- the rules of the VPN: ${left}`);
	return true;
}

/**
 * Sends the visitors back to the app's own port and takes the stand-in away; nothing to do without
 * one. Also for one that outlived the panel: the web server may still lead to it. Never throws: false when Caddy did not take the change, or the process is there still. In the
 * first case the stand-in stays, as removing it would be the gap, and the next deploy or restart of
 * the app tries again.
 */
export async function endStandby(
	id: string,
	d: StandbyDeps,
	emit: (line: string) => void
): Promise<boolean> {
	if (standbyPort(id) === undefined && !isSetAside(id)) return true;
	const name = standbyName(id);
	try {
		await retried(() => d.route(id, null));
	} catch (e) {
		emit(`!! the web server did not take the way back (${errMessage(e)}): ${name} stays`);
		return false;
	}
	// a panel that starts anew must not send them back to it, whatever becomes of the process
	unkeep(id, d.db);
	emit('-- the visitors are on the port of the app');
	await new Promise((r) => setTimeout(r, d.drainMs));
	return removeStandby(id, d, emit);
}

/**
 * Starts the release beside the live one, checks it there and sends the visitors to it. Throws when
 * the release does not work: the live one was not touched by then. Without a health check, with more
 * than one process or when Caddy does not take the change, the deploy goes on in place.
 */
async function standIn(
	{ row, opts, d, emit, nodeBin }: StepContext,
	releaseDir: string,
	rootOf: (releaseDir: string) => string,
	runSteps: StepRunner
): Promise<void> {
	if (!row.healthPath)
		return emit('-- no health check: started in place, not beside the live release');
	// One an earlier deploy left still has the visitors: they stay there while the app is started on
	// its own port, which may not answer now (that is why it was left)
	if (standbyPort(row.id) !== undefined)
		return emit('-- the visitors stay with the stand-in of an earlier deploy: started in place');
	const { verifyStarted, verifyListener, checkHealth } = releaseChecks(row, d, emit);
	const remove = (): Promise<boolean> => removeStandby(row.id, d, emit);
	const giveUpPort = async (): Promise<void> => {
		releasePort(row.id, d.db);
		await d.guard(row.id, d.db);
	};
	// one an earlier deploy could not remove: its port must not lose its rules while it runs
	if (!(await endStandby(row.id, d, emit)))
		return emit('-- the stand-in of an earlier deploy is there still: started in place');
	const port = await d.freePort(row.id);
	const open = await d.guard(row.id, d.db);
	if (open) {
		emit(`-- port ${port} could not be closed like the app's own (${open}): started in place`);
		return giveUpPort();
	}
	emit(`-- beside the live release: starting the new one on port ${port}`);
	try {
		const start = makeStarter(row, d.agent, nodeBin, runSteps, emit, rootOf, d.db, port);
		const names = await start(releaseDir);
		if (names.length === 0) return await giveUpPort();
		await verifyStarted(names);
		await checkHealth(names, opts.signal, port);
		await verifyListener(port);
	} catch (e) {
		await remove();
		if (opts.signal?.aborted) throw e;
		throw new Error(
			`${errMessage(e)}; the new release was tried on port ${port} beside the live one: an app that does not listen on PORT, or cannot run twice, needs "deploy without a gap" switched off`,
			{ cause: e }
		);
	}
	try {
		await d.route(row.id, port);
	} catch (e) {
		emit(`-- the web server did not take the change (${errMessage(e)}): started in place`);
		await remove();
		return;
	}
	emit('-- the visitors are with the new release; the app is started anew on its own port');
	await new Promise((r) => setTimeout(r, d.drainMs));
}

export async function runDeploy(
	row: AppRow,
	opts: DeployOptions,
	deps: Partial<DeployDeps> = {}
): Promise<DeployOutcome> {
	return appTurnLater(row.id, (take) => deployNow(row, opts, deps, take));
}

/**
 * The releases the processes of the app work in. pm2 names `current`, which has moved on: the folder
 * a process was started in is asked of the process itself (audit 2026-12-26).
 */
async function workedIn(row: AppRow, a: AgentLike): Promise<string[]> {
	const { processes } = await a.call('pm2.list', {}, { timeoutMs: 15_000 });
	const pids = processes.flatMap((p) => (ownsProcess(row.id, p.name) && p.pid ? [p.pid] : []));
	if (pids.length === 0) return [];
	const { paths } = await a.call('fs.realpath', { paths: pids.map((p) => `/proc/${p}/cwd`) });
	return paths.flatMap((p) => releaseOf(row.dir, p) ?? []);
}

/** `takeTurn`: from then on nobody else changes the processes of the app; the build needs none. */
async function deployNow(
	row: AppRow,
	opts: DeployOptions,
	deps: Partial<DeployDeps>,
	takeTurn: () => Promise<void>
): Promise<DeployOutcome> {
	const d: DeployDeps = {
		agent: realAgent,
		fetch: globalThis.fetch,
		db: deps.db ?? getDb(),
		now: () => new Date(),
		arch: process.arch === 'arm64' ? 'arm64' : 'x64',
		nodeExec: process.execPath,
		// tests name the Node file themselves and pin nothing unless they say so
		pinNode: deps.nodeExec ? null : process.version,
		saveDatabases,
		...standbyDefaults,
		freePort: (appId) => reservePort(appId, deps.db),
		...deps
	};
	// before the record and the pause of the app: a rollback needs no room and is never refused
	if (opts.kind !== 'rollback') await needRoom(row.dir);
	await needRelease(opts, d.agent);
	/**
	 * The app as it is saved now. The row a deploy was started with may be minutes old by the time
	 * the kept paths are linked and the process is started (the queue, the build): what was saved
	 * meanwhile was passed over, and the start at the end brought the old variables back (audit
	 * 2026-12-23). Who, where and with which Node the release is built stays as it began.
	 */
	const saved = (): AppRow => {
		const now = getApp(row.id, d.db);
		return now ? { ...now, user: row.user, dir: row.dir, nodeVersion: row.nodeVersion } : row;
	};
	const source = appSource(row);
	const log: string[] = [];
	let logBytes = 0;
	const emit = (line: string) => {
		if (logBytes < LOG_CAP) {
			log.push(line);
			logBytes += line.length + 1;
		}
		opts.emit?.(line);
	};
	const startedAt = d.now().toISOString();
	const previous = row.currentRelease;
	const releaseDir =
		opts.releaseDir ??
		`${row.dir}/releases/${nextReleaseName(d.now(), latest(previous, newestRelease('app', row.id, d.db)))}`;
	const rootOf = (dir: string) => releaseRoot(row, dir, d.db);
	const root =
		opts.rootDir ??
		(opts.kind === 'git' || opts.kind === 'archive' ? row.rootDir : rootOf(releaseDir));
	/** The app's own folder in this release. */
	const work = inRoot(releaseDir, root);
	const [inserted] = d.db
		.insert(deploy)
		.values({
			targetKind: 'app',
			targetId: row.id,
			kind: opts.kind,
			status: 'running',
			actor: opts.actor,
			startedAt,
			releaseDir,
			rootDir: root,
			ref: source.kind === 'git' ? source.branch : null
		})
		.returning({ id: deploy.id })
		.all();
	const id = inserted.id;
	row = await pinnedNode(row, d, emit, opts.signal);
	const nodeBin = nodeBinFor(row, d.arch, d.nodeExec);
	// the app's own variables are added for the recipe: builds and migrations read them too
	const baseEnv = { NODE_ENV: row.nodeEnv, PORT: String(row.port) };
	const runnerWith = (signal?: AbortSignal) =>
		makeStepRunner({
			agent: d.agent,
			user: row.user,
			dir: row.dir,
			env: baseEnv,
			path: appPath(nodeBin),
			emit,
			signal
		});
	const runSteps = runnerWith(opts.signal);
	// moving `current` and starting are never cut in the middle: a stop asked for then is heeded after
	const unbroken = runnerWith();
	let linked = previous;
	const switchTo = async (dir: string): Promise<void> => {
		await unbroken('switch', switchSteps(row.dir, dir));
		linked = dir;
	};
	const startFor = (dir: string): Promise<string[]> =>
		makeStarter(saved(), d.agent, nodeBin, unbroken, emit, rootOf, d.db)(dir);
	const heedStop = (): void => {
		if (opts.signal?.aborted) throw new Error('stopped');
	};
	let checks = releaseChecks(row, d, emit);

	const ctx: StepContext = { row, opts, d, emit, runSteps, nodeBin, baseEnv };
	let status: DeployOutcome['status'] = 'ok';
	let error: string | null = null;
	let commit: string | null = null;
	let started: string[] = [];
	let switched = false;
	let wasRunning = true;
	let unfinished: Unfinished | undefined;
	/**
	 * Whether the app is known to work on its own port. While it is not, the visitors stay with the
	 * stand-in, whoever left it there: they were sent to a port nobody answered on when both the new
	 * and the previous release failed there (review 2026-12-26).
	 */
	let ownWorks = standbyPort(row.id) === undefined;
	/** The visitors leave the stand-in for the app only, never for a program that took its port. */
	const verifyOwn = async (): Promise<void> => {
		if (standbyPort(row.id) !== undefined) await checks.verifyListener(saved().port);
	};
	let stayTold = false;
	/** Ends the stand-in, or keeps it. True when nothing runs from the new release's folder for it. */
	const settleStandby = async (): Promise<boolean> => {
		if (standbyPort(row.id) === undefined) return true;
		if (ownWorks) return endStandby(row.id, d, emit);
		const dir = keptStandbys(d.db)[row.id]?.dir ?? releaseDir;
		keepStandby(row.id, dir, d.db);
		if (!stayTold)
			emit(`-- the visitors stay with ${dir} until the app answers on its own port again`);
		stayTold = true;
		return dir !== releaseDir;
	};
	try {
		emit(`== deploy ${opts.kind} -> ${releaseDir}`);
		// a version picked from the repository may not be on this server yet
		if (row.nodeVersion && !(await d.agent.call('fs.stat', { path: nodeBin }).catch(() => null))) {
			emit(`-- Node ${row.nodeVersion} is not installed: downloading it`);
			await d.agent.call(
				'runtime.install',
				{ version: row.nodeVersion },
				{ timeoutMs: 15 * 60_000, signal: opts.signal }
			);
			emit(`-- Node ${row.nodeVersion} installed`);
		}
		await fetchRelease(ctx, releaseDir, (c) => (commit = c));
		if (root && !(await d.agent.call('fs.stat', { path: work }).catch(() => null)))
			throw new Error(
				`folder "${root}" is not in the release: check the root folder in the app settings`
			);
		await keepShared(ctx, saved(), {
			release: releaseDir,
			work,
			previous: previous && previous !== releaseDir ? inRoot(previous, rootOf(previous)) : null
		});
		const env = appEnv(row);
		await runSteps('env', [envFileStep(nodeBin, work)], {
			...env,
			[ENV_KEYS_VAR]: Object.keys(env).join(',')
		});
		if (opts.kind !== 'rollback' && opts.kind !== 'resume')
			await runRecipe(ctx, { deployId: id, release: basename(releaseDir), work, env });
		heedStop();
		await takeTurn();
		heedStop();
		// what is saved now is what is started, and what is asked: a health path put right during the
		// build did not count, and the deploy went back (audit 2026-12-26)
		checks = releaseChecks(saved(), d, emit);
		wasRunning = await checks.isRunning();
		// a git or archive deploy can leave the start to the user; rollbacks and restores always start
		const leaveStopped =
			opts.leaveStopped ??
			(!row.startAfterDeploy && (opts.kind === 'git' || opts.kind === 'archive'));
		if (saved().zeroDowntime && previous && wasRunning && !leaveStopped && !opts.recovery)
			await standIn({ ...ctx, row: saved() }, releaseDir, rootOf, unbroken);
		heedStop();
		d.db
			.update(deploy)
			.set({ switchedAt: d.now().toISOString(), wasRunning })
			.where(eq(deploy.id, id))
			.run();
		// from here on the next start of the panel has to know what to put right
		await onDisk(d.db);
		switched = true;
		const workedBefore = ownWorks;
		ownWorks = false;
		await switchTo(releaseDir);
		if (opts.leaveStopped) await removeProcesses(row.id, d.agent);
		if (leaveStopped) {
			emit('-- start: off for this app; start or restart it from the overview');
			// its stand-in went with the processes
			ownWorks = opts.leaveStopped === true || workedBefore;
		} else {
			started = await startFor(releaseDir);
			await checks.verifyStarted(started);
			heedStop();
			await checks.checkHealth(started, opts.signal);
			await verifyOwn();
			ownWorks = true;
			heedStop();
		}
		// before old releases go: one of them may be what the stand-in runs from
		await settleStandby();
		setCurrentRelease(row.id, releaseDir, d.db);
		// the clone went through the account: the key in the repository is no longer used
		if (opts.kind === 'git') await dropDeployKey(row, d.db);
		if (opts.kind !== 'rollback')
			await (async () => {
				// not started: what runs is the release of some deploys ago, and it reads its files on
				const running = leaveStopped && wasRunning ? await workedIn(row, d.agent) : [];
				await unbroken('prune', [
					pruneStep(
						getMaintenance(d.db).appReleases,
						failedReleases('app', row.id, releaseDir, d.db),
						{ paths: appSharedPaths(row), roots: releaseRoots(row, d.db) },
						[releaseDir, previous, keptStandbys(d.db)[row.id]?.dir, ...running]
					)
				]);
			})().catch((e: Error) => emit(`-- prune skipped: ${e.message}`));
		emit('== done');
	} catch (e) {
		// it may have failed before its turn: what comes now touches the processes and the stand-in
		await takeTurn();
		const stopped = opts.signal?.aborted === true;
		error = stopped ? 'stopped by the user' : errMessage(e);
		emit(`!! ${error}`);
		status = stopped ? 'cancelled' : 'failed';
		started = [];
		if (!switched) {
			// nothing of the live release was touched: it goes on as it is, running or stopped
			if (previous) emit(`-- ${previous} was not touched`);
		} else if (previous === null) {
			// nothing to go back to: what does not work must not go on restarting itself
			await removeProcesses(row.id, d.agent).catch((re: Error) => emit(`!! ${re.message}`));
			await unbroken('switch', [
				{
					name: 'unlink',
					cmd: 'rm',
					args: ['-f', `${row.dir}/current`],
					timeoutMs: 10_000,
					okCodes: [0]
				}
			]).then(
				() => (linked = null),
				(re: Error) => emit(`-- current not removed: ${re.message}`)
			);
		} else if (previous !== releaseDir) {
			emit(`-- rolling back to ${previous}`);
			// a stop asked for in the last check leaves this from the release that goes: the visitors
			// were sent to a port the one that comes back never answered on
			ownWorks = false;
			try {
				await switchTo(previous);
				if (wasRunning) {
					started = await startFor(previous);
					// the release gone back to passes the same checks, or the deploy says it did not:
					// "rolled back" means the previous release answers again
					await checks.verifyStarted(started);
					await checks.checkHealth(started);
					await verifyOwn();
					ownWorks = true;
				} else {
					emit('-- it was stopped before the deploy and stays stopped');
					await removeProcesses(row.id, d.agent);
					ownWorks = true;
				}
				if (!stopped) status = 'rolled_back';
				emit('-- rollback done');
			} catch (re) {
				const why = errMessage(re);
				status = 'failed';
				error = `${error}; the previous release did not come back healthy either: ${why}`;
				emit(`!! rollback failed: ${why}`);
				// The agent went away in the middle (its own update, a restart): nothing it said
				// is about the app. The link may point at the new release and the record at the
				// old one; before, the app stayed like that until someone noticed (audit
				// 2026-12-23). Left as a note the panel works off when the agent answers again.
				if (!opts.recovery && !(await agentThere(d.agent, row.dir))) {
					unfinished = { releaseDir, previous, wasRunning };
					emit('-- the agent does not answer: the going back is done when it does');
				}
			}
		}
		// before the folder goes: the stand-in runs from it
		const free = await settleStandby();
		if (
			free &&
			(opts.kind === 'git' || opts.kind === 'archive') &&
			linked !== releaseDir &&
			!unfinished
		)
			await d.agent
				.call('fs.delete', { paths: [releaseDir], recursive: true }, { timeoutMs: 300_000 })
				.then(
					() => emit(`-- removed ${releaseDir}`),
					// nothing was fetched yet, or the next deploy removes it
					() => undefined
				);
	}
	// whatever became of the deploy, the app's own process is the one that stays, once it works
	await settleStandby();
	if (error && keptStandbys(d.db)[row.id])
		error = `${error}; the visitors stay with the new release until the app answers on its own port`;
	d.db
		.update(deploy)
		.set({ status, finishedAt: d.now().toISOString(), commit, log: log.join('\n'), error })
		.where(eq(deploy.id, id))
		.run();
	return {
		id,
		status,
		releaseDir: status === 'ok' ? releaseDir : null,
		commit,
		error,
		processNames: started,
		...(unfinished ? { unfinished } : {})
	};
}
