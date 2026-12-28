// Starts the current release of an app again, with the settings it has now.
import { setTimeout as sleep } from 'node:timers/promises';
import { standbyDefaults, endStandby } from '#lib/server/apps/deploy-standby.js';
import { agent as realAgent } from '#lib/server/agent/client.js';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { appEnv, type AppRow, getApp, inRoot, releaseRoot } from '#lib/server/apps/apps.js';
import { answersOnce } from '#lib/server/apps/deploy-checks.js';
import { appPath, type DeployDeps, nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { makeStarter } from '#lib/server/apps/deploy-start.js';
import { makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import { ENV_KEYS_VAR, envFileStep } from '#lib/server/apps/env-file.js';
import { rememberSettings } from '#lib/server/apps/release-settings.js';
import { standbyPort } from '#lib/server/apps/standby.js';
import { getDb } from '#lib/server/db/index.js';
import { log as logger } from '#lib/server/log.js';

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
		path: appPath(nodeBin, row),
		emit
	});
	// a program that reads `.env` itself got back a variable that was deleted since the deploy.
	// It must start all the same when the file cannot be written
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
	const names = await makeStarter({
		row,
		agent,
		nodeBin,
		runSteps,
		emit,
		rootOf: (dir) => releaseRoot(row, dir, deps.db),
		db: deps.db
	})(row.currentRelease);
	if (beside) {
		const f = deps.fetch ?? globalThis.fetch;
		const until = Date.now() + row.healthTimeoutMs;
		let works = await answersOnce(row, f, agent);
		while (!works && Date.now() < until) {
			await sleep(200);
			works = await answersOnce(row, f, agent);
		}
		if (works) await endStandby(row.id, { ...standbyDefaults, ...deps, agent }, emit);
		else throw new Error('the app does not answer; the visitors stay with the stand-in');
	}
	rememberSettings(row, row.currentRelease, deps.db ?? getDb());
	await agent.call('pm2.save', {}, { timeoutMs: 15_000 });
	return names;
}
