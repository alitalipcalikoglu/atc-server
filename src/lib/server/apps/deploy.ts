// Deploy pipeline for hosted apps: fetch the source into a new release directory (as the app user),
// run the recipe, switch the `current` symlink, (re)start pm2, check health and roll back when it
// fails. Every server action goes through the agent; `deps` can be swapped in tests. Its parts are in
// the `deploy-*.ts` files beside it.
import { wallsFirst } from '#lib/server/walls/limits.js';
import { standbyDefaults, endStandby, standIn } from '#lib/server/apps/deploy-standby.js';
import { basename } from 'node:path';
import { agent as realAgent } from '#lib/server/agent/client.js';
import { appTurnLater } from '#lib/server/apps/app-turn.js';
import {
	appEnv,
	type AppRow,
	appSharedPaths,
	appSource,
	getApp,
	inRoot,
	releaseRoot,
	releaseRoots,
	setCurrentRelease
} from '#lib/server/apps/apps.js';
import { removeProcesses } from '#lib/server/apps/app-account.js';
import { releaseChecks } from '#lib/server/apps/deploy-checks.js';
import {
	appPath,
	agentThere,
	cappedLog,
	type DeployDeps,
	type DeployOptions,
	type DeployOutcome,
	nodeBinFor,
	type StepContext,
	type Unfinished
} from '#lib/server/apps/deploy-context.js';
import { saveDatabases } from '#lib/server/apps/deploy-db.js';
import {
	failedReleases,
	fetchRelease,
	keepShared,
	latest,
	newestRelease,
	nextReleaseName,
	refusedDeploy,
	runRecipe,
	workedIn
} from '#lib/server/apps/deploy-release.js';
import {
	builtWith,
	haveNode,
	havePhp,
	pinnedNode,
	type ReleaseSettings,
	rememberSettings,
	saveSettings,
	settingsToGoBackTo
} from '#lib/server/apps/release-settings.js';
import { makeStarter } from '#lib/server/apps/deploy-start.js';
import {
	makeStepRunner,
	pruneStep,
	type StepRunner,
	switchSteps
} from '#lib/server/apps/deploy-steps.js';
import { ENV_KEYS_VAR, envFileStep } from '#lib/server/apps/env-file.js';
import { keepStandby, keptStandbys, standbyPort } from '#lib/server/apps/standby.js';
import { onDisk } from '#lib/server/db/durable.js';
import { getDb } from '#lib/server/db/index.js';
import { deploy } from '#lib/server/db/schema.js';
import { dropDeployKey } from '#lib/server/git/git-access.js';
import { reservePort } from '#lib/server/host/host-ports.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { errMessage } from '#lib/shared/error-message.js';
import { eq } from 'drizzle-orm';

/** One deploy: what it works with, and how far it got. */
type Run = StepContext & {
	/** Its record. */
	id: number;
	/** The release that was live when it began; null for the first one. */
	previous: string | null;
	releaseDir: string;
	/** The app's own folder in this release, and its path. */
	root: string;
	work: string;
	/** Those of the release that is gone back to, in place of the app's; saved once it runs. */
	settings: ReleaseSettings | null;
	/** From then on nobody else changes the processes of the app; the build needs none. */
	takeTurn: () => Promise<void>;
	/** Moving `current` and starting are never cut in the middle: a stop asked for then is heeded after. */
	unbroken: StepRunner;
	checks: ReturnType<typeof releaseChecks>;
	/** The text of its log. */
	logText: () => string;

	status: DeployOutcome['status'];
	error: string | null;
	commit: string | null;
	/** Where `current` leads. */
	linked: string | null;
	/** The live release was touched: going back has something to do. */
	switched: boolean;
	wasRunning: boolean;
	/** The processes that were started last. */
	started: string[];
	unfinished?: Unfinished;
	/**
	 * Whether the app is known to work on its own port. While it is not, the visitors stay with the
	 * stand-in, whoever left it there: they were sent to a port nobody answered on when both the new
	 * and the previous release failed there.
	 */
	ownWorks: boolean;
	stayTold: boolean;
};

const rootOf =
	({ row, d }: Pick<Run, 'row' | 'd'>) =>
	(dir: string): string =>
		releaseRoot(row, dir, d.db);
const fetched = ({ opts }: Pick<Run, 'opts'>): boolean =>
	opts.kind === 'git' || opts.kind === 'archive';
const heedStop = ({ opts }: Run): void => {
	if (opts.signal?.aborted) throw new Error('stopped');
};

/**
 * The app as it is saved now. The row a deploy was started with may be minutes old by the time
 * the kept paths are linked and the process is started (the queue, the build): what was saved
 * meanwhile was passed over, and the start at the end brought the old variables back.
 * Who, where and with which Node or PHP the release is built stays as it began.
 */
function saved({ row, d, settings }: Run): AppRow {
	const now = getApp(row.id, d.db);
	return now ? { ...now, user: row.user, dir: row.dir, ...builtWith(row, now), ...settings } : row;
}
/** What was started works: it is what this release runs with from now on, and so does the app. */
function keepSettings(r: Run, dir: string): void {
	if (r.settings) saveSettings(r.row.id, r.settings, r.d.db);
	rememberSettings(saved(r), dir, r.d.db);
}
const runnerWith = (
	{ d, row, nodeBin, baseEnv, emit }: Omit<StepContext, 'runSteps' | 'opts'>,
	signal?: AbortSignal
): StepRunner =>
	makeStepRunner({
		agent: d.agent,
		user: row.user,
		dir: row.dir,
		env: baseEnv,
		path: appPath(nodeBin, row),
		emit,
		signal
	});

async function switchTo(r: Run, dir: string): Promise<void> {
	await r.unbroken('switch', switchSteps(r.row.dir, dir));
	r.linked = dir;
}

const startFor = (r: Run, dir: string): Promise<string[]> =>
	makeStarter({
		row: saved(r),
		agent: r.d.agent,
		nodeBin: r.nodeBin,
		runSteps: r.unbroken,
		emit: r.emit,
		rootOf: rootOf(r),
		db: r.d.db
	})(dir);

/** The visitors leave the stand-in for the app only, never for a program that took its port. */
async function verifyOwn(r: Run): Promise<void> {
	if (standbyPort(r.row.id) !== undefined) await r.checks.verifyListener(saved(r).port);
	r.ownWorks = true;
}

/** Ends the stand-in, or keeps it. True when nothing runs from the new release's folder for it. */
async function settleStandby(r: Run): Promise<boolean> {
	const { row, d, emit, releaseDir } = r;
	if (standbyPort(row.id) === undefined) return true;
	if (r.ownWorks) return endStandby(row.id, d, emit);
	const dir = keptStandbys(d.db)[row.id]?.dir ?? releaseDir;
	keepStandby(row.id, dir, d.db);
	if (!r.stayTold)
		emit(`-- the visitors stay with ${dir} until the app answers on its own port again`);
	r.stayTold = true;
	return dir !== releaseDir;
}

/** Refuses a deploy that cannot be done, and writes the record of one that can. */
async function begin(
	given: AppRow,
	opts: DeployOptions,
	deps: Partial<DeployDeps>,
	takeTurn: () => Promise<void>
): Promise<Run> {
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
	const { emit, text: logText } = cappedLog(opts.emit);
	const previous = given.currentRelease;
	const startedAt = d.now().toISOString();
	const releaseDir =
		opts.releaseDir ??
		`${given.dir}/releases/${nextReleaseName(d.now(), latest(previous, newestRelease('app', given.id, d.db)))}`;
	const root =
		opts.rootDir ?? (fetched({ opts }) ? given.rootDir : rootOf({ row: given, d })(releaseDir));
	const source = appSource(given);
	const [{ id }] = d.db
		.insert(deploy)
		.values({
			targetKind: 'app',
			targetId: given.id,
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
	const settings =
		opts.kind === 'rollback' ? await settingsToGoBackTo(given, releaseDir, d, emit) : null;
	const row = await pinnedNode({ ...given, ...settings }, d, emit, opts.signal);
	const nodeBin = nodeBinFor(row, d.arch, d.nodeExec);
	// the app's own variables are added for the recipe: builds and migrations read them too
	const baseEnv = { NODE_ENV: row.nodeEnv, PORT: String(row.port) };
	const context = { d, row, nodeBin, baseEnv, emit };
	return {
		...context,
		opts,
		runSteps: runnerWith(context, opts.signal),
		settings,
		id,
		previous,
		releaseDir,
		root,
		work: inRoot(releaseDir, root),
		takeTurn,
		unbroken: runnerWith(context),
		checks: releaseChecks(row, d, emit),
		logText,
		status: 'ok',
		error: null,
		commit: null,
		linked: previous,
		switched: false,
		wasRunning: true,
		started: [],
		ownWorks: standbyPort(row.id) === undefined,
		stayTold: false
	};
}

/** Fetches and builds the release in its folder; the live one runs on untouched. */
async function prepare(r: Run): Promise<void> {
	const { row, opts, d, emit, nodeBin, previous, releaseDir, root, work } = r;
	emit(`== deploy ${opts.kind} -> ${releaseDir}`);
	await wallsFirst(saved(r), emit, d.db, d.agent);
	// a version picked from the repository may not be on this server yet
	await haveNode(row.nodeVersion, d, emit, opts.signal);
	await havePhp(row, d, emit, opts.signal);
	await fetchRelease(r, releaseDir, (c) => (r.commit = c));
	if (root && !(await d.agent.call('fs.stat', { path: work }).catch(() => null)))
		throw new Error(
			`folder "${root}" is not in the release: check the root folder in the app settings`
		);
	await keepShared(r, saved(r), {
		release: releaseDir,
		work,
		previous: previous && previous !== releaseDir ? inRoot(previous, rootOf(r)(previous)) : null
	});
	const env = appEnv(row);
	await r.runSteps('env', [envFileStep(nodeBin, work)], {
		...env,
		[ENV_KEYS_VAR]: Object.keys(env).join(',')
	});
	if (opts.kind !== 'rollback' && opts.kind !== 'resume')
		await runRecipe(r, { deployId: r.id, release: basename(releaseDir), work, env });
}

/** Makes the release the live one: beside the old one first when it can, then in its place. */
async function activate(r: Run): Promise<void> {
	const { row, opts, d, emit, previous, releaseDir } = r;
	heedStop(r);
	await r.takeTurn();
	heedStop(r);
	// what is saved now is what is started, and what is asked: a health path put right during the
	// build did not count, and the deploy went back
	r.checks = releaseChecks(saved(r), d, emit);
	r.wasRunning = await r.checks.isRunning();
	// a git or archive deploy can leave the start to the user; rollbacks and restores always start
	const leaveStopped = opts.leaveStopped ?? (!row.startAfterDeploy && fetched(r));
	if (saved(r).zeroDowntime && previous && r.wasRunning && !leaveStopped && !opts.recovery)
		await standIn({ ...r, row: saved(r), runSteps: r.unbroken }, releaseDir, rootOf(r));
	heedStop(r);
	d.db
		.update(deploy)
		.set({ switchedAt: d.now().toISOString(), wasRunning: r.wasRunning })
		.where(eq(deploy.id, r.id))
		.run();
	// from here on the next start of the panel has to know what to put right
	await onDisk(d.db);
	r.switched = true;
	const workedBefore = r.ownWorks;
	r.ownWorks = false;
	await switchTo(r, releaseDir);
	if (opts.leaveStopped) await removeProcesses(row.id, d.agent);
	if (leaveStopped) {
		emit('-- start: off for this app; start or restart it from the overview');
		// its stand-in went with the processes
		r.ownWorks = opts.leaveStopped === true || workedBefore;
	} else {
		r.started = await startFor(r, releaseDir);
		await r.checks.verifyStarted(r.started);
		heedStop(r);
		await r.checks.checkHealth(r.started, opts.signal);
		await verifyOwn(r);
		heedStop(r);
	}
	// before old releases go: one of them may be what the stand-in runs from
	await settleStandby(r);
	setCurrentRelease(row.id, releaseDir, d.db);
	keepSettings(r, releaseDir);
	// the clone went through the account: the key in the repository is no longer used
	if (opts.kind === 'git') await dropDeployKey(row, d.db);
	if (opts.kind !== 'rollback')
		await prune(r, leaveStopped).catch((e: Error) => emit(`-- prune skipped: ${e.message}`));
	emit('== done');
}

/** Removes the releases nothing needs any more. */
async function prune(r: Run, leaveStopped: boolean): Promise<void> {
	const { row, d, previous, releaseDir } = r;
	// not started: what runs is the release of some deploys ago, and it reads its files on
	const running = leaveStopped && r.wasRunning ? await workedIn(row, d.agent) : [];
	await r.unbroken('prune', [
		pruneStep(
			getMaintenance(d.db).appReleases,
			failedReleases('app', row.id, releaseDir, d.db),
			{ paths: appSharedPaths(row), roots: releaseRoots(row, d.db) },
			[releaseDir, previous, keptStandbys(d.db)[row.id]?.dir, ...running]
		)
	]);
}

/** After a failure or a stop: puts back what the deploy touched, and removes what it fetched. */
async function goBack(r: Run, e: unknown): Promise<void> {
	const { opts, d, emit, previous, releaseDir, row } = r;
	// it may have failed before its turn: what comes now touches the processes and the stand-in
	await r.takeTurn();
	const stopped = opts.signal?.aborted === true;
	r.error = stopped ? 'stopped by the user' : errMessage(e);
	emit(`!! ${r.error}`);
	r.status = stopped ? 'cancelled' : 'failed';
	r.started = [];
	if (!r.switched) {
		// nothing of the live release was touched: it goes on as it is, running or stopped
		if (previous) emit(`-- ${previous} was not touched`);
	} else if (previous === null) await takeDown(r);
	else if (previous !== releaseDir) await bringBack(r, previous, stopped);
	// before the folder goes: the stand-in runs from it
	const free = await settleStandby(r);
	const gone = { paths: [releaseDir], recursive: true, below: row.dir };
	if (free && fetched(r) && r.linked !== releaseDir && !r.unfinished)
		await d.agent.call('fs.delete', gone, { timeoutMs: 300_000 }).then(
			() => emit(`-- removed ${releaseDir}`),
			// nothing was fetched yet, or the next deploy removes it
			() => undefined
		);
}

/** Nothing to go back to: what does not work must not go on restarting itself. */
async function takeDown(r: Run): Promise<void> {
	const { row, d, emit } = r;
	await removeProcesses(row.id, d.agent).catch((re: Error) => emit(`!! ${re.message}`));
	await r
		.unbroken('switch', [
			{
				name: 'unlink',
				cmd: 'rm',
				args: ['-f', `${row.dir}/current`],
				timeoutMs: 10_000,
				okCodes: [0]
			}
		])
		.then(
			() => (r.linked = null),
			(re: Error) => emit(`-- current not removed: ${re.message}`)
		);
}

/** The release of before is live again, running when it ran. */
async function bringBack(r: Run, previous: string, stopped: boolean): Promise<void> {
	const { row, opts, d, emit, releaseDir, wasRunning } = r;
	emit(`-- rolling back to ${previous}`);
	// a stop asked for in the last check leaves this from the release that goes: the visitors
	// were sent to a port the one that comes back never answered on
	r.ownWorks = false;
	try {
		// a rollback that failed had the settings of the release it went to
		const { nodeVersion, php } = getApp(row.id, d.db) ?? row;
		r.settings = await settingsToGoBackTo(
			{ ...saved({ ...r, settings: null }), nodeVersion, php },
			previous,
			d,
			emit,
			{ variables: true }
		);
		r.row = { ...r.row, nodeVersion, php, ...r.settings };
		r.nodeBin = nodeBinFor(r.row, d.arch, d.nodeExec);
		r.unbroken = runnerWith(r);
		await switchTo(r, previous);
		if (wasRunning) {
			r.started = await startFor(r, previous);
			// the release gone back to passes the same checks, or the deploy says it did not:
			// "rolled back" means the previous release answers again
			await r.checks.verifyStarted(r.started);
			await r.checks.checkHealth(r.started);
			await verifyOwn(r);
		} else {
			emit('-- it was stopped before the deploy and stays stopped');
			await removeProcesses(row.id, d.agent);
			r.ownWorks = true;
		}
		keepSettings(r, previous);
		if (r.settings) r.error = `${r.error}; the settings the previous release ran with are back`;
		if (!stopped) r.status = 'rolled_back';
		emit('-- rollback done');
	} catch (re) {
		const why = errMessage(re);
		r.status = 'failed';
		r.error = `${r.error}; the previous release did not come back healthy either: ${why}`;
		emit(`!! rollback failed: ${why}`);
		// The agent went away in the middle (its own update, a restart): nothing it said
		// is about the app. The link may point at the new release and the record at the
		// old one; before, the app stayed like that until someone noticed.
		// Left as a note the panel works off when the agent answers again.
		if (!opts.recovery && !(await agentThere(d.agent, row.dir))) {
			r.unfinished = { releaseDir, previous, wasRunning };
			emit('-- the agent does not answer: the going back is done when it does');
		}
	}
}

/** Writes down what became of the deploy. */
async function end(r: Run): Promise<DeployOutcome> {
	const { row, d, id, commit } = r;
	// whatever became of the deploy, the app's own process is the one that stays, once it works
	await settleStandby(r);
	if (r.error && keptStandbys(d.db)[row.id])
		r.error = `${r.error}; the visitors stay with the new release until the app answers on its own port`;
	const { status, error } = r;
	d.db
		.update(deploy)
		.set({ status, finishedAt: d.now().toISOString(), commit, log: r.logText(), error })
		.where(eq(deploy.id, id))
		.run();
	return {
		id,
		status,
		releaseDir: status === 'ok' ? r.releaseDir : null,
		commit,
		error,
		processNames: r.started,
		...(r.unfinished ? { unfinished: r.unfinished } : {})
	};
}

export async function runDeploy(
	row: AppRow,
	opts: DeployOptions,
	deps: Partial<DeployDeps> = {}
): Promise<DeployOutcome> {
	return appTurnLater(row.id, async (takeTurn) => {
		const { agent = realAgent, db = getDb(), now = () => new Date() } = deps;
		const target = { kind: 'app' as const, id: row.id, dir: row.dir };
		const refused = await refusedDeploy(target, opts, { agent, db, now });
		if (refused) return refused;
		const run = await begin(row, opts, deps, takeTurn);
		try {
			await prepare(run);
			await activate(run);
		} catch (e) {
			await goBack(run, e);
		}
		return end(run);
	});
}
