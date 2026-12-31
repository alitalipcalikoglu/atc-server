// The way back of an app built from a Dockerfile: after a deploy that did not work, and after one the
// panel's own stop cut short. The compose file of before is put in its place, started, and asked.
import { STACK_JOB } from '#lib/server/docker/stack-turn.js';
import { and, desc, eq, gt, gte, isNotNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { healthCheck } from '#lib/server/apps/deploy-checks.js';
import { deployRunning } from '#lib/server/apps/deploy-jobs.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy, stack as stackTable } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker/docker.js';
import {
	getStack,
	readCompose,
	STACK_FILE,
	STACK_IDLE_MS,
	startServices,
	writeCompose
} from '#lib/server/docker/stacks.js';
import {
	composeOf,
	getImageApp,
	imageHome,
	imageIn,
	imageSettings,
	notesIn
} from '#lib/server/images/image-apps.js';
import {
	composeOfRelease,
	currentImageRelease,
	imageOf,
	openFiles
} from '#lib/server/images/image-releases.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import {
	dropQueued,
	enqueue,
	finishQueued,
	postponeQueued,
	queuedState,
	type QueueOutcome,
	registerQueueHandler
} from '#lib/server/platform/job-queue.js';
import { type Job, JobConflictError, startJob } from '#lib/server/platform/jobs.js';
import { containerAddress, followContainers } from '#lib/server/sites/container-sites.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

type Emit = (line: string) => void;
export type HealthDeps = { fetch?: typeof fetch; healthMs?: number };
/** How long an app may take until it answers its health path. */
const HEALTH_MS = 60_000;

/**
 * Asks the health path until it answers well; throws when it does not in time. What is asked is what
 * the compose file says: the release that comes back is asked at its own path and port.
 */
export async function needHealthy(
	name: string,
	compose: string,
	emit: Emit,
	deps: HealthDeps
): Promise<void> {
	const notes = notesIn(compose);
	if (!notes) emit('-- made before its health path was kept with it: only that it runs is known');
	if (!notes?.healthPath) return;
	const { healthPath, port } = notes;
	const ref = `${name}/${name}`;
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

/** The file of the stack is another one: what was read of it before no longer counts. */
export const touch = (name: string, db: Db): void => {
	db.update(stackTable)
		.set({ updatedAt: new Date().toISOString() })
		.where(eq(stackTable.name, name))
		.run();
};

const ifThere = (e: unknown): null => {
	if (e instanceof AgentError && e.code === 'not_found') return null;
	throw e;
};

/** The file of before in its place again, running and answering. Null: it does; otherwise why it does not. */
export async function putBack(
	name: string,
	compose: string | null,
	{ agent, emit, ...deps }: { agent: AgentLike; emit: Emit } & HealthDeps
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
				{ idleMs: STACK_IDLE_MS }
			);
			// cut before the file was written, or taken away by a try that did not get to its end
			await agent
				.call('fs.delete', { paths: [`${stack.dir}/${STACK_FILE}`], recursive: false })
				.catch(ifThere);
			return null;
		}
		emit('-- going back to the image of before');
		await writeCompose(stack.dir, compose, undefined, agent);
		touch(name, getDb());
		await startServices(stack, emit, agent);
		// that its container started is no proof that it answers
		await needHealthy(name, compose, emit, deps);
		emit('-- rollback done');
		return null;
	} catch (e) {
		const why = errMessage(e);
		emit(`!! rollback failed: ${why}`);
		return why;
	}
}

// ---- a deploy the panel's stop cut short ---------------------------------------------------------

type Cut = typeof deploy.$inferSelect;
const RECOVER = 'image-recover';
export const recoverKey = (name: string): string => `${RECOVER}:${name}`;
/** The key its events are told under; apps of pm2 have theirs in the same kind. */
export const recoverEvent = (name: string): string => `stack:${name}`;

/**
 * Boot, before the running deploys are closed as failed: each is noted, a first one too. What it left
 * is a folder and an image, or a container half replaced.
 */
export function noteCutImageDeploys(db: Db = getDb()): number {
	const cut = db
		.select()
		.from(deploy)
		.where(and(eq(deploy.status, 'running'), eq(deploy.targetKind, 'stack')))
		.all();
	for (const d of cut)
		enqueue(recoverKey(d.targetId), RECOVER, { name: d.targetId, deployId: d.id }, db);
	return cut.length;
}

/** Neither the new container nor the one of before runs, and nothing else would try again. */
export function keepTrying(name: string, deployId: number, why: string, db: Db): void {
	enqueue(recoverKey(name), RECOVER, { name, deployId, ended: true }, db);
	postponeQueued(recoverKey(name), why, db);
	unrecovered(name, why, db);
}
const unrecovered = (name: string, body: string, db: Db): unknown =>
	fire(
		'deploy.recovery',
		recoverEvent(name),
		{ severity: 'critical', title: say('deploy_unrecovered', { name }), body },
		{ db }
	);

/** What to put back: the file the deploy replaced. A deploy of before that was kept: the last good. */
function replacedBy(d: Cut, db: Db): string | null {
	const files = openFiles(d.startedWith);
	if (files) return files.previous;
	const release = currentImageRelease(d.targetId, db);
	const row = getImageApp(d.targetId, db);
	if (!release || !row) return null;
	return (
		composeOfRelease(d.targetId, release, db) ??
		composeOf(d.targetId, imageSettings(row), imageOf(d.targetId, release))
	);
}

/**
 * Whether what the cut deploy left is still there: nothing, the file it replaced, its own, or that
 * of a later deploy that did not end well either. Tries go on for hours: a restore or an edit since
 * then is not undone.
 */
async function stillCut(d: Cut, db: Db, agent: AgentLike): Promise<boolean> {
	const name = d.targetId;
	const there = await readCompose(getStack(name), agent).catch(ifThere);
	const files = openFiles(d.startedWith);
	if (there === null || !files || there === files.compose || there === files.previous) return true;
	const tag = imageIn(name, there);
	return db
		.select({ dir: deploy.releaseDir })
		.from(deploy)
		.where(
			and(
				eq(deploy.targetKind, 'stack'),
				eq(deploy.targetId, name),
				gte(deploy.id, d.id),
				ne(deploy.status, 'ok')
			)
		)
		.all()
		.some(({ dir }) => dir !== null && imageOf(name, dir) === tag);
}

/** `ended`: the deploy was not cut, its way back did not work. */
type Deps = HealthDeps & { agent?: AgentLike; db?: Db; ended?: boolean };
/** Puts one cut deploy right; throws when the app does not work again. */
export async function recoverImage(d: Cut, emit: Emit, deps: Deps = {}): Promise<void> {
	const { agent = realAgent, db = getDb(), ended = false, ...health } = deps;
	const name = d.targetId;
	const told = { name };
	emit(`== the deploy of ${d.startedAt} ${ended ? 'left nothing that runs' : 'was cut short'}`);
	const switched = d.switchedAt !== null && (await stillCut(d, db, agent));
	if (d.switchedAt !== null && !switched) emit('-- another file is in its place by now: it stays');
	const before = switched ? replacedBy(d, db) : null;
	if (switched) {
		const why = await putBack(name, before, { agent, emit, ...health });
		await followContainers();
		if (why !== null) {
			unrecovered(name, why, db);
			throw new Error(why);
		}
		// a try before this one may have said that it did not work
		resolve(
			'deploy.recovery',
			recoverEvent(name),
			{ title: say('deploy_recovered', told) },
			{ db }
		);
	}
	const built = d.kind !== 'rollback' && d.releaseDir?.startsWith(`${imageHome(name)}/releases/`);
	if (built && d.releaseDir) {
		const tag = imageOf(name, d.releaseDir);
		await agent
			.call(
				'fs.delete',
				{ paths: [d.releaseDir], recursive: true, below: imageHome(name) },
				{ timeoutMs: 300_000 }
			)
			.catch(() => undefined);
		const now = switched ? before : await readCompose(getStack(name), agent).catch(() => null);
		if (now === null || imageIn(name, now) !== tag)
			await agent.call('docker.image.remove', { id: tag }).catch(() => undefined);
	}
	db.update(deploy)
		.set({ startedWith: null, ...(before === null ? {} : { status: 'rolled_back' as const }) })
		.where(eq(deploy.id, d.id))
		.run();
	// nobody cut it: that the alert ends says that it runs again
	if (ended) return;
	const first = (switched || d.switchedAt === null) && !before && !currentImageRelease(name, db);
	const what = first ? 'deploy_cut_first' : before ? 'deploy_cut_back' : 'deploy_cut_untouched';
	notify(
		'deploy.recovery',
		{
			key: recoverEvent(name),
			severity: 'warning',
			title: say('deploy_cut', told),
			body: say(what)
		},
		{ db }
	);
}

/** The deploy a note is about; a note of an earlier version names only the app. */
const cutDeploy = (name: string, id: number | undefined, db: Db): Cut | undefined =>
	db
		.select()
		.from(deploy)
		.where(
			and(
				eq(deploy.targetKind, 'stack'),
				eq(deploy.targetId, name),
				id === undefined ? isNotNull(deploy.switchedAt) : eq(deploy.id, id)
			)
		)
		.orderBy(desc(deploy.id))
		.limit(1)
		.get();
/** A deploy that went well since then put another container in its place. */
const over = (d: Cut, db: Db): boolean =>
	db
		.select({ id: deploy.id })
		.from(deploy)
		.where(
			and(
				eq(deploy.targetKind, 'stack'),
				eq(deploy.targetId, d.targetId),
				eq(deploy.status, 'ok'),
				gt(deploy.id, d.id)
			)
		)
		.get() !== undefined;

/**
 * What the end of a job of the app means for a recovery of it. One that failed is tried again; one
 * put off is over once somebody changed the containers by hand.
 */
export function afterJob(job: Pick<Job, 'kind' | 'status' | 'error'>): void {
	const [, line, name] = /^(deploy:stack|docker\.stack):(.+)$/.exec(job.kind) ?? [];
	const key = name ? recoverKey(name) : '';
	const state = name ? queuedState(key) : null;
	if (!state) return;
	const failed = job.status === 'failed';
	if (state.status === 'running' && failed) postponeQueued(key, job.error ?? 'failed');
	else if (state.status !== 'running' && state.error !== null) {
		// a deploy says itself what became of the container (image-deploy.ts)
		if (!failed && line === 'docker.stack') dropQueued(key);
	} else finishQueued(key);
}

registerQueueHandler(
	RECOVER,
	z.object({
		name: z.string().max(100),
		deployId: z.number().int().optional(),
		ended: z.boolean().optional()
	}),
	({ name, deployId, ended }): QueueOutcome => {
		const d = getImageApp(name) ? cutDeploy(name, deployId, getDb()) : undefined;
		if (!d || over(d, getDb())) return 'gone';
		// a push came first: when it does not bring a good image, what it went back to is this one
		if (deployRunning('stack', name)) return 'wait';
		try {
			startJob(`${STACK_JOB}:${name}`, (emit) => recoverImage(d, emit, { ended }), {
				exclusive: true,
				urgent: true
			});
			return 'started';
		} catch (e) {
			if (e instanceof JobConflictError) return 'wait';
			throw e;
		}
	}
);
