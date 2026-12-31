// The commands a deploy runs as the user of the app, and the runner that hands them to the agent.
import { setTimeout as sleep } from 'node:timers/promises';
import { basename } from 'node:path';
import { failsAgain } from '#lib/deploy-diagnosis.js';
import * as m from '#lib/paraglide/messages.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { RecipeStep } from '#lib/server/apps/app-input.js';
import { rescueScript } from '#lib/server/apps/shared-paths.js';
import { INSPECT_STEP } from '#lib/server/apps/start-plan.js';
import type { GitAccess } from '#lib/server/git/git-access.js';
import { needsShell, splitArgs } from '#lib/server/platform/argv.js';

export type JobStep = {
	name: string;
	cmd: string;
	args: string[];
	cwd?: string;
	timeoutMs: number;
	okCodes: number[];
};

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

/** Written for every PHP app: one without a composer.json has nothing for Composer to do. */
const COMPOSER_INSTALL =
	'[ -f composer.json ] || { echo "no composer.json in this folder: skipped"; exit 0; }\nexec composer "$@"';

export const stepRuns = (r: RecipeStep): boolean => r.enabled !== false;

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
		if (cmd === 'composer' && args[0] === 'install')
			return { ...step, cmd: 'bash', args: ['-c', COMPOSER_INSTALL, 'composer', ...args] };
		return { ...step, cmd, args };
	});
}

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
				await sleep(buildRetry.ms);
				const rest = await run(lockSuffix, steps.slice(at), env, tries + 1);
				return commitLine ?? rest;
			}
			throw new Error(
				failed?.status === 'timeout'
					? m.deploy_error_step_timeout({ step: failed.name })
					: m.deploy_error_step({ step: failed?.name ?? '?' })
			);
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

/**
 * One commit instead of the newest of a branch: $1 = address, $2 = commit, $3 = release folder. A
 * server that does not hand out single commits gives its branches and tags whole. Prints `gone` when
 * the repository answered and does not have the commit; not to be reached is an error.
 */
export const COMMIT_SCRIPT = `
set -e
git init -q -- "$3"
cd "$3"
git remote add origin "$1"
git fetch -q --depth 1 origin "$2" 2>/dev/null \
	|| git fetch -q --tags origin '+refs/heads/*:refs/remotes/origin/*'
git cat-file -e "$2^{commit}" 2>/dev/null || { echo gone; exit 0; }
git checkout -q --detach "$2"
`.trim();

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
						'--',
						ctx.access?.url ?? ctx.source.url,
						// whole: "main" alone also names `feature/main`, which git lists first
						`refs/heads/${ctx.source.branch}`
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
	// server whose clock had been set back.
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
