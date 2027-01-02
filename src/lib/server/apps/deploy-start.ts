// Starts a release: the processes of its start plan, handed to pm2.
import { FRONT_VAR, phpFront } from '#lib/server/apps/php-front.js';
import { appPath, type StepContext } from '#lib/server/apps/deploy-context.js';
import {
	inspectStep,
	INSPECT_STEP,
	processNames,
	resolveStartPlan,
	type StartPlan
} from '#lib/server/apps/start-plan.js';
import { dirname } from 'node:path';
import type { AgentLike } from '#lib/server/agent/client.js';
import { pm2Name } from '#lib/server/apps/app-names.js';
import { changeProcess } from '#lib/server/apps/app-turn.js';
import { appEnv, inRoot, setProcessExpected } from '#lib/server/apps/apps.js';
import { deleteProcess, ownProcessNames } from '#lib/server/apps/app-account.js';
import { standbyName, standbyPort } from '#lib/server/apps/standby.js';
import type { Db } from '#lib/server/db/index.js';
import { INSTALL_DIR } from '#lib/shared/paths.js';
import { wallsFirst } from '#lib/server/walls/limits.js';
import { withoutPm2Names } from '#lib/shared/pm2-env.js';

/**
 * Starts every entry of a release's plan with the app's current settings (environment, start file,
 * memory limit, instances) and drops processes of the app that the plan no longer has. A deploy
 * ends with it; a restart from the panel runs it on the current release.
 */
export function makeStarter({
	row,
	agent,
	nodeBin,
	runSteps,
	emit,
	rootOf,
	db,
	standby
}: Pick<StepContext, 'row' | 'nodeBin' | 'runSteps' | 'emit'> & {
	agent: AgentLike;
	rootOf: (releaseDir: string) => string;
	db?: Db;
	/** Starts the release as the app's stand-in on this port instead (standby.ts). */
	standby?: number;
}): (dir: string) => Promise<string[]> {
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
		// its variables may name another database than when the deploy began
		await wallsFirst(row, emit, db, agent);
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
						...appPath(nodeBin, row),
						'/usr/local/bin:/usr/bin:/bin'
					].join(':'),
					...baseEnv,
					...entry.env,
					...userEnv,
					...(standby === undefined ? {} : { PORT: String(standby) }),
					...(plan.kind === 'php' ? { [FRONT_VAR]: phpFront(row.id) } : {})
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
