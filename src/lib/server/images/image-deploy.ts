// A deploy of an app built from a Dockerfile: the repository is fetched into a folder of its own,
// the image is made from it, and only then is the container that runs replaced. One that does not
// come up, or does not answer its health check, gives its place back to the image of before.
import { STACK_JOB } from '#lib/server/docker/stack-turn.js';
import { eq } from 'drizzle-orm';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { cappedLog, type DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { type DeployJobOptions, setStackBuilds } from '#lib/server/apps/deploy-jobs.js';
import { dropHook } from '#lib/server/apps/deploy-hooks.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { latest, newestRelease, nextReleaseName } from '#lib/server/apps/deploy-release.js';
import { onDisk } from '#lib/server/db/durable.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy, imageApp } from '#lib/server/db/schema.js';
import {
	dockerFolders,
	getStack,
	readCompose,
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
	imageIn,
	IMAGES_DIR,
	imageSettings,
	imageSource,
	type Made,
	mirrorId
} from '#lib/server/images/image-apps.js';
import { dropQueued } from '#lib/server/platform/job-queue.js';
import { jobHooks, noStopFromHere } from '#lib/server/platform/jobs.js';
import { needRoom } from '#lib/server/platform/room.js';
import { followContainers } from '#lib/server/sites/container-sites.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';
import { buildImage, bringImage } from '#lib/server/images/image-build.js';
import {
	afterJob,
	keepTrying,
	needHealthy,
	putBack,
	recoverEvent,
	recoverKey,
	touch
} from '#lib/server/images/image-back.js';
import {
	composeOfRelease,
	currentImageRelease,
	imageOf,
	keptImages,
	pruneImages,
	sealFiles
} from '#lib/server/images/image-releases.js';
import { resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import * as m from '#lib/paraglide/messages.js';

type Deps = {
	agent?: AgentLike;
	db?: Db;
	now?: () => Date;
	fetch?: typeof fetch;
	healthMs?: number;
};
type Emit = (line: string) => void;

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
	let made: Made | undefined;
	let status: DeployOutcome['status'] = 'ok';
	let error: string | null = null;
	/** The file of before, once it was replaced; null: there was none. */
	let replaced: { compose: string | null } | null = null;
	/** Neither the new one nor the one of before runs: why. */
	let stuck: string | null = null;
	let compose = '';
	/** What the release is started with, once it proved to work. */
	let files: string | null = null;
	const stack = getStack(name);
	try {
		emit(`== deploy ${opts.kind} -> ${tag}`);
		if (!back) {
			await needRoom(...(await dockerFolders(agent)), IMAGES_DIR);
			made = await buildImage(
				row,
				releaseDir,
				tag,
				{ agent, db, emit, signal },
				(c) => (commit = c)
			);
		} else if (!(await keptImages(name, agent)).includes(tag))
			throw new Error(m.images_error_image_gone());
		if (signal.aborted) throw new Error('stopped');
		// what is saved now is what is started: the build may have taken minutes
		const saved = imageSettings(getImageApp(name, db) ?? row);
		// going back: the image with the settings it ran with, not with those of a newer one
		const kept = back ? composeOfRelease(name, releaseDir, db) : null;
		if (back) emit(kept ? '-- with the settings it ran with' : '-- with the settings of now');
		compose = kept ?? composeOf(name, saved, tag, made);
		// "could not be read" is not "there is none": the app would be taken down as a first deploy
		const old = await readCompose(stack, agent).catch((e: unknown) => {
			if (e instanceof AgentError && e.code === 'not_found') return null;
			throw e;
		});
		db.update(deploy)
			.set({
				switchedAt: now().toISOString(),
				startedWith: sealFiles({ compose, previous: old })
			})
			.where(eq(deploy.id, id))
			.run();
		// the way back has to outlive a power cut from here on
		await onDisk(db);
		// from here on the container is replaced: stopping half way would leave none
		noStopFromHere(signal);
		replaced = { compose: old };
		await writeCompose(stack.dir, compose, undefined, agent);
		touch(name, db);
		await startServices(stack, emit, agent);
		await needHealthy(name, compose, emit, deps);
		const running = [tag, (old && imageIn(name, old)) ?? tag];
		await pruneImages(name, running, { agent, db, emit }).catch((e: unknown) =>
			emit(`-- clean-up skipped: ${errMessage(e)}`)
		);
		files = sealFiles({ compose, previous: null });
		emit('== done');
	} catch (e) {
		const stopped = signal.aborted;
		error = stopped ? 'stopped by the user' : errMessage(e);
		emit(`!! ${error}`);
		status = stopped ? 'cancelled' : 'failed';
		if (replaced) {
			const went = await putBack(name, replaced.compose, {
				agent,
				emit,
				fetch: deps.fetch,
				healthMs: deps.healthMs
			});
			if (went === null)
				status = stopped ? 'cancelled' : replaced.compose ? 'rolled_back' : 'failed';
			else {
				error = m.images_error_back({ error, why: went });
				stuck = went;
				// what has to come back is kept until it runs
				files = sealFiles({ compose, previous: replaced.compose });
			}
		}
		// the image nothing runs, a failed first deploy's too; a rollback goes to one that is kept. When
		// the one before could not be brought back, this one may still be what there is
		if (!back && stuck === null)
			await agent.call('docker.image.remove', { id: tag }).catch(() => undefined);
	}
	if (replaced) await followContainers();
	db.update(deploy)
		.set({
			status,
			finishedAt: now().toISOString(),
			commit,
			log: text(),
			error,
			startedWith: files
		})
		.where(eq(deploy.id, id))
		.run();
	if (stuck !== null) keepTrying(name, id, stuck, db);
	else if (replaced) dropQueued(recoverKey(name), db);
	if (status === 'ok')
		resolve(
			'deploy.recovery',
			recoverEvent(name),
			{ title: say('deploy_recovered', { name }) },
			{ db }
		);
	return { id, status, releaseDir: status === 'ok' ? releaseDir : null, commit, error };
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
	jobHooks.finished.push(afterJob);
	// its image went (a server the backup was restored to, a clean-up by hand): made again
	stackHooks.beforeUp = async (stack, emit, agent, signal) => {
		const row = getImageApp(stack.name);
		if (!row) return;
		const other = await bringImage(row, await readCompose(stack, agent), { agent, emit, signal });
		if (other === null) return;
		await writeCompose(stack.dir, other, undefined, agent);
		touch(stack.name, getDb());
	};
	stackHooks.beforeRestore = (row, compose, emit, agent, o) =>
		bringImage(row, compose, { agent, emit, ...o });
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
