// The folder of a release: its name, the files in it, the paths it keeps, the recipe, and which ones go.
import { basename } from 'node:path';
import type { AgentLike } from '#lib/server/agent/client.js';
import { ownsProcess } from '#lib/server/apps/app-names.js';
import {
	appRecipe,
	type AppRow,
	appSharedPaths,
	appSource,
	startsWithNpm
} from '#lib/server/apps/apps.js';
import { type AppSource } from '#lib/server/apps/source.js';
import { releaseOf } from '#lib/server/apps/deploy-records.js';
import {
	appPath,
	type DeployOptions,
	type DeployOutcome,
	type StepContext
} from '#lib/server/apps/deploy-context.js';
import { databaseSteps, type DbChange } from '#lib/server/apps/deploy-db.js';
import {
	cloneSteps,
	COMMIT_SCRIPT,
	gitSshCommand,
	makeStepRunner,
	recipeToSteps,
	stepRuns,
	type StepRunner
} from '#lib/server/apps/deploy-steps.js';
import { sharedSteps, unmovedIn } from '#lib/server/apps/shared-paths.js';
import { INSPECT_STEP, parsePackageScripts } from '#lib/server/apps/start-plan.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { deploy } from '#lib/server/db/schema.js';
import { accountAccess, syncMirror } from '#lib/server/git/git-access.js';
import { fetchExtras } from '#lib/server/git/git-fetch.js';
import { needRoom } from '#lib/server/platform/room.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, desc, eq, isNotNull } from 'drizzle-orm';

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
export function newestRelease(
	kind: 'app' | 'site' | 'stack',
	id: string,
	db: Db = getDb()
): string | null {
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

/**
 * Pulls an uploaded archive into the release dir and hands it to `user`. `home`: the folder of the app
 * or site, whose account may write to the folders in it.
 */
export async function extractArchive(
	agent: AgentLike,
	archivePath: string,
	{ releaseDir, home }: { releaseDir: string; home: string },
	user: string,
	emit: (l: string) => void,
	signal?: AbortSignal
): Promise<void> {
	emit(`-- extract ${archivePath}`);
	const r = await agent.call(
		'fs.extract',
		{ archive: archivePath, dest: releaseDir, stripTop: true, below: home },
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
 * A deploy that works in a release that is there already (going back, a restore, the putting right
 * of a cut deploy) needs that folder: a release the pruning removed kept its "ok" record, the
 * shared step made the folder anew, `current` went to an empty folder and the running process was
 * replaced before anything failed. Nothing is touched when it is missing.
 */
async function needRelease(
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

/**
 * A deploy that cannot even begin (no room on the disk, the release is gone) is a failed deploy like
 * any other: written into the history and told. A push that ran into it was lost without a word.
 */
export async function refusedDeploy(
	target: { kind: 'app' | 'site'; id: string; dir: string },
	opts: Pick<DeployOptions, 'kind' | 'releaseDir' | 'actor' | 'emit'>,
	{ agent, db, now }: { agent: AgentLike; db: Db; now: () => Date }
): Promise<DeployOutcome | null> {
	const startedAt = now().toISOString();
	try {
		// a rollback needs no room and is never refused for it
		if (opts.kind !== 'rollback') await needRoom(target.dir);
		await needRelease(opts, agent);
		return null;
	} catch (e) {
		const error = errMessage(e);
		opts.emit?.(`!! ${error}`);
		const { id } = db
			.insert(deploy)
			.values({
				targetKind: target.kind,
				targetId: target.id,
				kind: opts.kind,
				status: 'failed',
				actor: opts.actor,
				startedAt,
				finishedAt: now().toISOString(),
				log: `!! ${error}\n`,
				error
			})
			.returning({ id: deploy.id })
			.get();
		return { id, status: 'failed', releaseDir: null, commit: null, error, processNames: [] };
	}
}

/** The repository answered, and no longer has the commit that was asked for. */
export class CommitGoneError extends Error {}

/**
 * Clones the branch into the release folder, through the mirror of its account or with the key of
 * `target`, with its submodules and large files; `commit`: that one instead of the newest. An app and a site come from Git the same way.
 */
export async function fetchGit(
	source: Extract<AppSource, { kind: 'git' }>,
	target: { id: string; user: string; dir: string },
	releaseDir: string,
	work: {
		agent: AgentLike;
		db: Db;
		emit: (line: string) => void;
		signal?: AbortSignal;
		runSteps: StepRunner;
		commit?: string;
	},
	onCommit: (commit: string | null) => void
): Promise<void> {
	const { agent, emit, signal, runSteps } = work;
	const access = accountAccess(source, work.db);
	const gitEnv = access
		? await syncMirror(
				target,
				access,
				source.branch,
				agent,
				(user, dir) => makeStepRunner({ agent, user, dir, emit, signal }),
				emit
			)
		: { GIT_SSH_COMMAND: gitSshCommand(target.dir) };
	const from = { url: access?.url ?? source.url, branch: source.branch };
	const [clone, tell] = cloneSteps(from, releaseDir);
	if (work.commit) {
		const args = ['-c', COMMIT_SCRIPT, INSPECT_STEP, from.url, work.commit, releaseDir];
		const step = { ...clone, name: INSPECT_STEP, cmd: 'bash', args };
		if ((await runSteps('deploy', [step], gitEnv)) === 'gone')
			throw new CommitGoneError(`commit ${work.commit} is not in the repository`);
	}
	onCommit(await runSteps('deploy', work.commit ? [tell] : [clone, tell], gitEnv));
	await fetchExtras(agent, runSteps, releaseDir, gitEnv, emit);
}

/**
 * Puts the files of the release in its folder. `onCommit`: told as soon as it is known, so that the
 * record names the commit of a deploy whose extras could not be fetched.
 */
export async function fetchRelease(
	{ row, opts, d, emit, runSteps }: StepContext,
	releaseDir: string,
	onCommit: (commit: string | null) => void
): Promise<void> {
	const source = appSource(row);
	if (opts.kind === 'git') {
		if (source.kind !== 'git') throw new Error('app has no git source');
		const work = { agent: d.agent, db: d.db, emit, signal: opts.signal, runSteps };
		await fetchGit(source, row, releaseDir, work, onCommit);
	} else if (opts.kind === 'archive') {
		if (!opts.archivePath) throw new Error('archive path missing');
		const to = { releaseDir, home: row.dir };
		await extractArchive(d.agent, opts.archivePath, to, row.user, emit, opts.signal);
	} else {
		emit(`-- ${opts.kind} to ${releaseDir}`);
	}
}

/**
 * Links the kept paths of the app into the release. `previous`: the app's folder in the release
 * that runs now, null when there is none or it is this one.
 */
export async function keepShared(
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
		path: appPath(nodeBin, row),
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
export async function runRecipe(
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

/**
 * The releases the processes of the app work in. pm2 names `current`, which has moved on: the folder
 * a process was started in is asked of the process itself.
 */
export async function workedIn(row: AppRow, a: AgentLike): Promise<string[]> {
	const { processes } = await a.call('pm2.list', {}, { timeoutMs: 15_000 });
	const pids = processes.flatMap((p) => (ownsProcess(row.id, p.name) && p.pid ? [p.pid] : []));
	if (pids.length === 0) return [];
	const { paths } = await a.call('fs.realpath', { paths: pids.map((p) => `/proc/${p}/cwd`) });
	return paths.flatMap((p) => releaseOf(row.dir, p) ?? []);
}
