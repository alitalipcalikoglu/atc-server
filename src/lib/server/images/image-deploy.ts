// A deploy of an app built from a Dockerfile: the repository is fetched into a folder of its own,
// the image is made from it, and only then is the container that runs replaced. One that does not
// come up, or does not answer its health check, gives its place back to the image of before.
import { basename } from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { healthCheck } from '#lib/server/apps/deploy-checks.js';
import { cappedLog, type DeployOutcome } from '#lib/server/apps/deploy-context.js';
import {
	type DeployJobOptions,
	setStackBuilds,
	startDeploy
} from '#lib/server/apps/deploy-jobs.js';
import { deployKeyOf } from '#lib/server/apps/deploy-key.js';
import { dropHook } from '#lib/server/apps/deploy-hooks.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import {
	fetchGit,
	latest,
	newestRelease,
	nextReleaseName
} from '#lib/server/apps/deploy-release.js';
import { makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy, imageApp, stack as stackTable } from '#lib/server/db/schema.js';
import { listContainers, listImages } from '#lib/server/docker/docker.js';
import {
	dockerFolders,
	getStack,
	readCompose,
	STACK_FILE,
	STACK_JOB,
	stackHooks,
	startServices,
	writeCompose
} from '#lib/server/docker/stacks.js';
import { removeMirror } from '#lib/server/git/git-access.js';
import { removeBuildAccount } from '#lib/server/host/build-account.js';
import {
	builderOf,
	composeOf,
	getImageApp,
	imageHome,
	type ImageAppRow,
	imageIn,
	IMAGES_DIR,
	imageSettings,
	imageSource,
	mirrorId,
	prepareHome
} from '#lib/server/images/image-apps.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { enqueue, finishQueued, registerQueueHandler } from '#lib/server/platform/job-queue.js';
import { jobHooks, JobConflictError, noStopFromHere } from '#lib/server/platform/jobs.js';
import { needRoom } from '#lib/server/platform/room.js';
import { containerAddress, followContainers } from '#lib/server/sites/container-sites.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { builtImage } from '#lib/shared/built-image.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';
import { z } from 'zod';

type Deps = {
	agent?: AgentLike;
	db?: Db;
	now?: () => Date;
	fetch?: typeof fetch;
	healthMs?: number;
};
type Emit = (line: string) => void;
/** How long an app may take until it answers its health path. */
const HEALTH_MS = 60_000;

/** The release of the last good deploy: its image is what runs. */
export function currentImageRelease(name: string, db: Db = getDb()): string | null {
	return (
		db
			.select({ dir: deploy.releaseDir })
			.from(deploy)
			.where(
				and(eq(deploy.targetKind, 'stack'), eq(deploy.targetId, name), eq(deploy.status, 'ok'))
			)
			.orderBy(desc(deploy.id))
			.get()?.dir ?? null
	);
}
/** The image of a release; its folder gave it the name and goes once the image is made. */
export const imageOf = (name: string, releaseDir: string): string =>
	builtImage(name, basename(releaseDir));

/** The release an image of ours belongs to. */
const releaseOf = (name: string, tag: string): string =>
	`${imageHome(name)}/releases/${tag.slice(tag.lastIndexOf(':') + 1)}`;
/**
 * The release that runs: the one the compose file names. A restore or a deploy that was taken back
 * may have put another there than the last good deploy, which stands in when the file is not read.
 */
export const runningRelease = (name: string): Promise<string | null> =>
	readCompose(getStack(name)).then(
		(text) => {
			const tag = imageIn(name, text);
			return tag && releaseOf(name, tag);
		},
		() => currentImageRelease(name)
	);

/** The images of this app that are on the server, newest first. */
export async function keptImages(name: string, agent?: AgentLike): Promise<string[]> {
	const { images } = agent ? await agent.call('docker.images', {}) : { images: await listImages() };
	const mine = builtImage(name, '');
	return images
		.flatMap((i) => i.tags)
		.filter((t) => t.startsWith(mine))
		.sort()
		.reverse();
}

/** Fetches the repository and makes the image `tag`; the folder is removed whatever happens. */
async function build(
	row: ImageAppRow,
	releaseDir: string,
	tag: string,
	{ agent, db, emit, signal }: { agent: AgentLike; db: Db; emit: Emit; signal?: AbortSignal },
	onCommit: (commit: string | null) => void
): Promise<void> {
	const settings = imageSettings(row);
	const { name: user, home: dir } = await prepareHome(row.stack, agent);
	const runSteps = makeStepRunner({ agent, user, dir, emit, signal });
	try {
		const work = { agent, db, emit, signal, runSteps };
		const from = { id: mirrorId(row.stack), user, dir };
		await fetchGit(imageSource(row), from, releaseDir, work, onCommit);
		const context = settings.folder ? `${releaseDir}/${settings.folder}` : releaseDir;
		const { paths } = await agent
			.call('fs.realpath', { paths: [releaseDir, context] })
			.catch(() => ({ paths: [] as (string | null)[] }));
		// a link on the way there would hand another folder of the server to the build
		if (!paths[0] || paths[1] !== context.replace(releaseDir, paths[0]))
			throw new Error(m.sites_error_folder_missing({ folder: settings.folder }));
		// what git keeps for itself is no part of the app, and would end up in the image with it
		await agent
			.call('fs.delete', { paths: [`${releaseDir}/.git`], recursive: true }, { timeoutMs: 300_000 })
			.catch(() => undefined);
		emit(`-- build ${settings.dockerfile}`);
		await agent.call(
			'docker.image.build',
			{ context, dockerfile: settings.dockerfile, tag, pull: true },
			{
				idleMs: 16 * 60_000,
				signal,
				onEvent: (e, data) => e === 'log' && emit((data as { line: string }).line)
			}
		);
	} finally {
		await agent
			.call(
				'fs.delete',
				{ paths: [releaseDir], recursive: true, below: dir },
				{ timeoutMs: 300_000 }
			)
			.catch(() => undefined);
	}
}

/** Asks the health path until it answers well; throws when it does not in time. */
async function needHealthy(row: ImageAppRow, emit: Emit, deps: Deps): Promise<void> {
	const { healthPath, port } = imageSettings(row);
	if (!healthPath) return;
	const ref = `${row.stack}/${row.stack}`;
	const { ok, status } = await healthCheck(
		// the container may get another address when Docker starts it again
		() => listContainers(true).then((all) => containerAddress(ref, port, all)),
		healthPath,
		deps.healthMs ?? HEALTH_MS,
		deps.fetch ?? fetch
	);
	if (!ok)
		throw new Error(
			status === null
				? m.images_error_health_silent({ port })
				: m.images_error_health_code({ path: healthPath, code: status })
		);
	emit(`-- healthy (${status})`);
}

/** Removes the images past the newest few; the one that runs and the one before it always stay. */
async function pruneImages(
	name: string,
	keep: readonly string[],
	{ agent, db, emit }: { agent: AgentLike; db: Db; emit: Emit }
): Promise<void> {
	const kept = await keptImages(name, agent);
	const max = Math.max(1, getMaintenance(db).appReleases);
	for (const tag of kept.filter((t, i) => i >= max && !keep.includes(t))) {
		await agent.call('docker.image.remove', { id: tag }, { timeoutMs: 120_000 }).then(
			() => emit(`-- removed ${tag}`),
			(e: unknown) => emit(`-- ${tag} stays: ${errMessage(e)}`)
		);
	}
}

/** The file of the stack is another one: what was read of it before no longer counts. */
const touch = (name: string, db: Db): void => {
	db.update(stackTable)
		.set({ updatedAt: new Date().toISOString() })
		.where(eq(stackTable.name, name))
		.run();
};

/** Everything of one deploy; its record is written whatever becomes of it. */
export async function runImageDeploy(
	name: string,
	opts: DeployJobOptions & { emit?: Emit },
	deps: Deps = {}
): Promise<DeployOutcome> {
	const { agent = realAgent, db = getDb(), now = () => new Date() } = deps;
	const row = getImageApp(name, db);
	if (!row) throw new Error(`stack ${name} not found`);
	const { emit, text } = cappedLog(opts.emit);
	const signal = opts.signal ?? new AbortController().signal;
	const before = currentImageRelease(name, db);
	const back = opts.kind === 'rollback';
	const releaseDir = back
		? opts.releaseDir!
		: `${imageHome(name)}/releases/${nextReleaseName(now(), latest(before, newestRelease('stack', name, db)))}`;
	const tag = imageOf(name, releaseDir);
	const { id } = db
		.insert(deploy)
		.values({
			targetKind: 'stack',
			targetId: name,
			kind: opts.kind,
			status: 'running',
			actor: opts.actor,
			startedAt: now().toISOString(),
			releaseDir,
			ref: imageSource(row).branch
		})
		.returning({ id: deploy.id })
		.get();
	let commit: string | null = null;
	let status: DeployOutcome['status'] = 'ok';
	let error: string | null = null;
	/** The file of before, once it was replaced; null: there was none. */
	let replaced: { compose: string | null } | null = null;
	const stack = getStack(name);
	try {
		emit(`== deploy ${opts.kind} -> ${tag}`);
		if (!back) {
			await needRoom(...(await dockerFolders(agent)), IMAGES_DIR);
			await build(row, releaseDir, tag, { agent, db, emit, signal }, (c) => (commit = c));
		} else if (!(await keptImages(name, agent)).includes(tag))
			throw new Error(m.images_error_image_gone());
		if (signal.aborted) throw new Error('stopped');
		// what is saved now is what is started: the build may have taken minutes
		const latestRow = getImageApp(name, db) ?? row;
		// "could not be read" is not "there is none": the app would be taken down as a first deploy
		const old = await readCompose(stack, agent).catch((e: unknown) => {
			if (e instanceof AgentError && e.code === 'not_found') return null;
			throw e;
		});
		db.update(deploy).set({ switchedAt: now().toISOString() }).where(eq(deploy.id, id)).run();
		// from here on the container is replaced: stopping half way would leave none
		noStopFromHere(signal);
		replaced = { compose: old };
		await writeCompose(stack.dir, composeOf(name, imageSettings(latestRow), tag), undefined, agent);
		touch(name, db);
		await startServices(stack, emit, agent);
		await needHealthy(latestRow, emit, deps);
		const running = [tag, (old && imageIn(name, old)) ?? tag];
		await pruneImages(name, running, { agent, db, emit }).catch((e: unknown) =>
			emit(`-- clean-up skipped: ${errMessage(e)}`)
		);
		emit('== done');
	} catch (e) {
		const stopped = signal.aborted;
		error = stopped ? 'stopped by the user' : errMessage(e);
		emit(`!! ${error}`);
		status = stopped ? 'cancelled' : 'failed';
		if (replaced) {
			const went = await putBack(name, replaced.compose, { agent, emit });
			if (went === null)
				status = stopped ? 'cancelled' : replaced.compose ? 'rolled_back' : 'failed';
			else error = m.images_error_back({ error, why: went });
		}
		// the image nothing runs; a rollback goes to one that is kept
		if (!back && status !== 'failed')
			await agent.call('docker.image.remove', { id: tag }).catch(() => undefined);
	}
	if (replaced) await followContainers();
	db.update(deploy)
		.set({ status, finishedAt: now().toISOString(), commit, log: text(), error })
		.where(eq(deploy.id, id))
		.run();
	return { id, status, releaseDir: status === 'ok' ? releaseDir : null, commit, error };
}

/** The file of before in its place again, and running. Null: it is; otherwise why it is not. */
async function putBack(
	name: string,
	compose: string | null,
	{ agent, emit }: { agent: AgentLike; emit: Emit }
): Promise<string | null> {
	const stack = getStack(name);
	try {
		if (compose === null) {
			// a first deploy: what does not work must not go on restarting itself
			await agent.call(
				'docker.compose',
				{
					project: name,
					dir: stack.dir,
					file: STACK_FILE,
					verb: 'down',
					removeVolumes: false
				},
				{ timeoutMs: 10 * 60_000 }
			);
			await agent.call('fs.delete', { paths: [`${stack.dir}/${STACK_FILE}`], recursive: false });
			return null;
		}
		emit('-- going back to the image of before');
		await writeCompose(stack.dir, compose, undefined, agent);
		touch(name, getDb());
		await startServices(stack, emit, agent);
		emit('-- rollback done');
		return null;
	} catch (e) {
		const why = errMessage(e);
		emit(`!! rollback failed: ${why}`);
		return why;
	}
}

// ---- a deploy the panel's stop cut short ---------------------------------------------------------

const RECOVER = 'image-recover';
const recoverKey = (name: string): string => `${RECOVER}:${name}`;

/**
 * Boot, before the running deploys are closed as failed: the ones that had begun to replace the
 * container are noted, and the last good image is started again. Before that point nothing changed.
 */
export function noteCutImageDeploys(db: Db = getDb()): number {
	const cut = db
		.select()
		.from(deploy)
		.where(and(eq(deploy.status, 'running'), eq(deploy.targetKind, 'stack')))
		.all()
		.filter((d) => d.switchedAt !== null && currentImageRelease(d.targetId, db) !== null);
	for (const d of cut) enqueue(recoverKey(d.targetId), RECOVER, { name: d.targetId }, db);
	return cut.length;
}
registerQueueHandler(RECOVER, z.object({ name: z.string().max(100) }), ({ name }) => {
	const release = getImageApp(name) ? currentImageRelease(name) : null;
	if (!release) return 'gone';
	try {
		startDeploy('stack', name, { kind: 'rollback', actor: 'panel', releaseDir: release });
		return 'started';
	} catch (e) {
		// a push came first: it brings a good image, or goes back by itself
		if (e instanceof JobConflictError) return 'gone';
		throw e;
	}
});

/**
 * Makes the image a compose file names when it is not on this server: a backup holds the app and
 * its data, not its images. The newest commit is built; the one of the backup may be long gone.
 */
async function bringImage(
	row: ImageAppRow,
	compose: string,
	{ agent, emit, signal }: { agent: AgentLike; emit: Emit; signal?: AbortSignal }
): Promise<void> {
	const name = row.stack;
	const tag = imageIn(name, compose);
	if (!tag || (await keptImages(name, agent)).includes(tag)) return;
	emit(`-- ${tag} is not on this server: made again from the newest commit`);
	const source = imageSource(row);
	const own = source.publicKey && !source.accountId;
	const account = await prepareHome(name, agent);
	// the private half of the key stayed on the other server
	const key = own ? await deployKeyOf(agent, account.name, account.home) : null;
	const releaseDir = releaseOf(name, tag);
	try {
		await build(row, releaseDir, tag, { agent, db: getDb(), emit, signal }, () => undefined);
	} catch (e) {
		if (key === null || key === source.publicKey) throw e;
		throw new Error(m.images_error_new_key({ error: errMessage(e), key }), { cause: e });
	}
}

/** Registers what other folders ask of this one; called once, at boot. */
export function registerImages(): void {
	setStackBuilds({
		there: (name) => getImageApp(name) !== undefined,
		source: (name) => {
			const row = getImageApp(name);
			return row ? imageSource(row) : null;
		},
		account: (name) => ({ user: builderOf(name).name, dir: imageHome(name) }),
		run: (name, opts, emit) => runImageDeploy(name, { ...opts, emit }),
		otherJob: (name) => `${STACK_JOB}:${name}`
	});
	jobHooks.finished.push((job) => {
		if (job.kind.startsWith('deploy:stack:'))
			finishQueued(recoverKey(job.kind.slice('deploy:stack:'.length)));
	});
	// its image went (a server the backup was restored to, a clean-up by hand): made again
	stackHooks.beforeUp = async (stack, emit, agent, signal) => {
		const row = getImageApp(stack.name);
		if (row) await bringImage(row, await readCompose(stack, agent), { agent, emit, signal });
	};
	stackHooks.beforeRestore = (row, compose, emit, agent) =>
		bringImage(row, compose, { agent, emit });
	stackHooks.removed = (name, emit, agent) => removeImageApp(name, emit, agent);
}

/** Removes what a deleted app leaves beside its stack: images, account, mirror, hook and history. */
async function removeImageApp(name: string, emit: Emit, agent: AgentLike): Promise<void> {
	const row = getImageApp(name);
	if (!row) return;
	const tried = async (what: string, work: Promise<unknown>): Promise<void> => {
		await work.catch((e: unknown) => emit(`-- ${what} stays: ${errMessage(e)}`));
	};
	await dropHook('stack', name, imageSource(row));
	for (const tag of await keptImages(name, agent).catch(() => []))
		await tried(tag, agent.call('docker.image.remove', { id: tag }, { timeoutMs: 120_000 }));
	await tried('mirror', removeMirror(mirrorId(name), agent));
	await tried(imageHome(name), removeBuildAccount(builderOf(name), agent));
	dropDeploys('stack', name);
	getDb().delete(imageApp).where(eq(imageApp.stack, name)).run();
}
