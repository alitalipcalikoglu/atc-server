// package.json scripts of an app's current release: listed on the Deploy tab and run on request as a
// job (`npm run <name>` as the app user, in the release directory, with the app's environment).
import type { JobKind } from '#lib/job-kinds.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '#lib/shared/error-message.js';
import { agent } from '#lib/server/agent/client.js';
import { controlServing } from '#lib/server/apps/app-runtime.js';
import { appEnv, appSource, type AppRow } from '#lib/server/apps/apps.js';
import { setReleaseCommit } from '#lib/server/apps/deploy-records.js';
import { appPath, nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { gitSshCommand, makeStepRunner, type StepRunner } from '#lib/server/apps/deploy-steps.js';
import { INSTALL_DIR } from '#lib/shared/paths.js';
import { accountAccess, syncMirror } from '#lib/server/git/git-access.js';
import { runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { deployRunning } from '#lib/server/apps/deploy-jobs.js';
import { parsePackageScripts } from '#lib/server/apps/start-plan.js';

export type PackageScript = { name: string; command: string };

const SCRIPT_TIMEOUT_MS = 30 * 60_000;
const PACKAGE_MAX_BYTES = 256 * 1024;

export const scriptJobKind = (appId: string): JobKind => `app.script:${appId}`;
/** A deploy or a script of the app that is still writing into its folder; none: undefined. */
export const appWorkRunning = (appId: string): Job | undefined =>
	deployRunning('app', appId) ?? runningJob(scriptJobKind(appId));

/** The scripts of the release's package.json; [] when the file is missing or unreadable. */
export async function listPackageScripts(releaseDir: string): Promise<PackageScript[]> {
	const r = await agent
		.call('fs.read', { path: `${releaseDir}/package.json`, maxBytes: PACKAGE_MAX_BYTES })
		.catch(() => null);
	if (!r) return [];
	try {
		return parsePackageScripts(r.content);
	} catch {
		return [];
	}
}

const POLL_MS = 700;

/** Carries out what the script asked of `pm2` until `signal` aborts; returns when it has stopped. */
export async function servePm2Requests(
	file: string,
	signal: AbortSignal,
	act: (action: 'restart' | 'stop') => Promise<void>,
	emit: (line: string) => void,
	via: Pick<typeof agent, 'call'> = agent,
	pollMs = POLL_MS
): Promise<void> {
	while (!signal.aborted) {
		const want = await via
			.call('fs.read', { path: file, maxBytes: 64 })
			.then((r) => r.content.trim())
			.catch(() => null);
		if (want !== null) {
			if (want === 'restart' || want === 'stop') {
				emit(`-- ${want} requested by the script`);
				await act(want).catch((e: unknown) => emit(`!! ${want} failed: ${errMessage(e)}`));
			}
			await via.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
		}
		await sleep(pollMs);
	}
}

/** Lets `git pull` in a script reach the app's repository; a failure must not stop other scripts. */
async function gitEnvFor(
	row: AppRow,
	runnerFor: (user: string, dir: string) => StepRunner,
	emit: (line: string) => void
): Promise<Record<string, string>> {
	const source = appSource(row);
	if (source.kind !== 'git') return {};
	try {
		const access = accountAccess(source);
		if (!access) return { GIT_SSH_COMMAND: gitSshCommand(row.dir) };
		return await syncMirror(row, access, source.branch, agent, runnerFor);
	} catch (e) {
		emit(`-- git is not available to this script: ${errMessage(e)}`);
		return {};
	}
}

// `npm prune` rewrites the lock file, and a changed tracked file makes `git pull` refuse
const CLEAN_LOCK =
	'git rev-parse -q --git-dir >/dev/null 2>&1 || exit 0; for f in package-lock.json npm-shrinkwrap.json; do git ls-files --error-unmatch "$f" >/dev/null 2>&1 && git checkout -q -- "$f"; done; exit 0';

/** A script may have pulled: the panel compares the remote with what the release holds now. */
async function recordCommit(releaseDir: string, run: StepRunner): Promise<void> {
	const args = ['-C', releaseDir, 'rev-parse', 'HEAD'];
	const head = await run('script', [
		{ name: 'commit', cmd: 'git', args, timeoutMs: 10_000, okCodes: [0] }
	]).catch(() => null);
	if (head && /^[0-9a-f]{40}$/.test(head)) setReleaseCommit(releaseDir, head);
}

/** What a shell of the app works with: its own Node and package managers, and its variables. */
export const appShell = (row: AppRow): { env: Record<string, string>; path: string[] } => ({
	env: { NODE_ENV: row.nodeEnv, PORT: String(row.port), ...appEnv(row) },
	// `pm2` is the panel's own (install/script-bin/pm2): the real one is out of an app's reach
	path: [...appPath(nodeBinFor(row), row), `${INSTALL_DIR}/script-bin`]
});

/**
 * What a scheduled task of the app runs with: the PATH its process and its scripts have (its own
 * Node first, the tools of the folder it runs in by their name), PORT, NODE_ENV and its variables.
 * Without it `node` and `npm` were whatever the system had, or nothing.
 */
export const appTaskEnv = (row: AppRow, cwd: string): Record<string, string> => {
	const shell = appShell(row);
	return {
		PATH: [`${cwd}/node_modules/.bin`, ...shell.path, SYSTEM_PATH].join(':'),
		...shell.env
	};
};
const SYSTEM_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/** Runs `npm run <script>` in the current release as a job; one script per app at a time. */
export function startScript(row: AppRow, releaseDir: string, script: string): Job {
	const shell = appShell(row);
	return startJob(
		scriptJobKind(row.id),
		async (emit) => {
			const runnerFor = (user: string, dir: string) => makeStepRunner({ agent, user, dir, emit });
			const gitEnv = await gitEnvFor(row, runnerFor, emit);
			const request = `${row.dir}/shared/.pm2-request`;
			const run = makeStepRunner({
				agent,
				user: row.user,
				dir: row.dir,
				env: {
					...shell.env,
					...gitEnv,
					// `pm2` in a script hands restart and stop over to the panel (install/script-bin/pm2)
					ATC_PM2_REQUEST: request,
					NPM_CONFIG_SCRIPT_SHELL: `${INSTALL_DIR}/script-shell`
				},
				path: shell.path,
				emit
			});
			const step = { cwd: releaseDir, timeoutMs: 30_000, okCodes: [0] };
			const isGit = appSource(row).kind === 'git';
			if (isGit)
				await run('script', [
					{ ...step, name: 'lock-file', cmd: 'bash', args: ['-c', CLEAN_LOCK] }
				]);
			emit(`-- npm run ${script} (${releaseDir}, as ${row.user})`);
			const done = new AbortController();
			const serving = servePm2Requests(
				request,
				done.signal,
				(action) => controlServing(row, action),
				emit
			);
			try {
				await run('script', [
					{ ...step, name: script, cmd: 'npm', args: ['run', script], timeoutMs: SCRIPT_TIMEOUT_MS }
				]);
			} finally {
				done.abort();
				await serving;
				if (isGit && row.currentRelease) await recordCommit(row.currentRelease, run);
			}
		},
		{ exclusive: true }
	);
}
