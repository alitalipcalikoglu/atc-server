// Deploys as panel jobs: one running deploy per target, log lines streamed through the job registry
// (`/api/jobs/[id]/stream`), the deploy row written by the pipeline itself. Archive deploys first
// receive the upload in a folder only root enters, then run like any other deploy.
import type { JobKind } from '#lib/job-kinds.js';
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getApp, type AppRow } from '#lib/server/apps/apps.js';
import { type AppSource } from '#lib/server/apps/source.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import type { DeployKind, DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { uploadFromBody } from '#lib/server/host/files.js';
import { log } from '#lib/server/log.js';
import { invalidateListings } from '#lib/server/host/files-view.js';
import { JobConflictError, runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { runSiteDeploy } from '#lib/server/sites/site-deploy.js';
import { getSite } from '#lib/server/sites/sites.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';

export type DeployTarget = 'app' | 'site' | 'stack';
/** What this folder asks of whoever keeps the stacks that are built here (images/ registers it). */
export type StackBuilds = {
	there: (id: string) => boolean;
	source: (id: string) => AppSource | null;
	/** The account that reads the repository, and its folder. */
	account: (id: string) => { user: string; dir: string };
	run: (id: string, opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome>;
	/** The job kind that changes the same containers: neither runs beside the other. */
	otherJob: (id: string) => string;
};
let stackBuilds: StackBuilds | null = null;
export const setStackBuilds = (b: StackBuilds): void => {
	stackBuilds = b;
};
export const builtStacks = (): StackBuilds => {
	if (!stackBuilds) throw new Error('nothing builds stacks here');
	return stackBuilds;
};
/** The name of what is deployed to; undefined when it is gone. */
const targetName = (target: DeployTarget, id: string): string | undefined =>
	target === 'stack'
		? builtStacks().there(id)
			? id
			: undefined
		: (target === 'app' ? getApp(id) : getSite(id))?.name;
export const deployJobKind = (target: DeployTarget, id: string): JobKind =>
	`deploy:${target}:${id}`;
/** The deploy of a site or an app that is running now, if any. */
export const deployRunning = (target: DeployTarget, id: string): Job | undefined =>
	runningJob(deployJobKind(target, id));

/** The job that deletes a site or an app (and everything it holds). */
export const deleteJobKind = (target: 'app' | 'site', id: string): JobKind =>
	`${target}.delete:${id}`;

export const archiveName = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(/^[A-Za-z0-9._-]+\.(zip|tar\.gz|tgz|tar)$/, 'archive name');

/**
 * Where an uploaded archive waits for its deploy: a folder only root enters.
 *
 * before: it waited in `uploads` of the app's own folder, which the app's account writes
 * to. Between the upload and the moment root opened it, that account could put a link to an archive
 * only root reads in its place (or make the whole folder one), and was handed the content as its
 * next release.
 */
export const DEPLOY_UPLOADS = '/var/cache/atc-server/deploy-uploads';
export const uploadsDir = (target: DeployTarget, id: string) => `${DEPLOY_UPLOADS}/${target}-${id}`;
/** An archive nobody deployed (the panel was restarted in between) is removed after this long. */
export const UPLOAD_KEPT_MS = 24 * 3_600_000;

/** Unique path for an uploaded archive, keeping the extension the agent sniffs on. */
export function archivePath(
	target: DeployTarget,
	id: string,
	name: string,
	now = new Date()
): string {
	const stamp = now
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, '');
	return `${uploadsDir(target, id)}/${stamp}-${name}`;
}

export type DeployJobOptions = {
	kind: DeployKind;
	actor: string;
	archivePath?: string;
	releaseDir?: string;
	/** The app's folder inside `releaseDir`, when no deploy record here says it. */
	rootDir?: string;
	/** The app was stopped: put the release in place only. */
	leaveStopped?: boolean;
	/** Puts a cut deploy right (deploy-recovery.ts), which tells about it itself. */
	recovery?: boolean;
	signal?: AbortSignal;
};

export type Runners = {
	app: (row: AppRow, opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome>;
	site: (row: SiteRow, opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome>;
	stack?: StackBuilds['run'];
};
export const defaultRunners: Runners = {
	app: (row, opts, emit) =>
		runDeploy(
			row,
			{ ...opts, emit },
			// E2E: no app listens on the port, so the health check answers 200, and nothing can crash
			// right after the start, so the settle wait is skipped
			fake()
				? {
						fetch: () => Promise.resolve(new Response(null, { status: 200 })),
						settleMs: 0,
						drainMs: 0
					}
				: {}
		),
	site: (row, opts, emit) => runSiteDeploy(row, { ...opts, emit })
};

/** Hooks other modules (notifications) attach to; called after every finished deploy. */
export const deployHooks: {
	/** Called at the end of every one, whatever became of it, those that put a cut one right included. */
	settled: ((target: DeployTarget, id: string) => void)[];
	finished: ((target: DeployTarget, name: string, outcome: DeployOutcome, id: string) => void)[];
} = { settled: [], finished: [] };
function announce(target: DeployTarget, name: string, outcome: DeployOutcome, id: string): void {
	invalidateListings(); // a deploy wrote a release directory the file tabs may be showing
	for (const fn of deployHooks.finished) {
		try {
			fn(target, name, outcome, id);
		} catch (e) {
			log.error({ err: e }, 'deploy hook failed');
		}
	}
}

/**
 * Starts a deploy job for an app or a site. Throws `JobConflictError` while one is running for the
 * same target. The job result is the `DeployOutcome`; a failed or rolled-back deploy still ends the
 * job with status `failed` so the UI shows it red.
 */
export function startDeploy(
	target: DeployTarget,
	id: string,
	opts: DeployJobOptions,
	runners: Runners = defaultRunners,
	a: AgentLike = agent
): Job {
	const name = targetName(target, id);
	if (name === undefined) throw new Error(`${target} not found`);
	needOtherIdle(target, id);
	// its files are being deleted: a deploy would write into what goes away
	if (target !== 'stack' && runningJob(deleteJobKind(target, id)))
		throw new Error(m.deploy_error_deleting());
	return startJob(
		deployJobKind(target, id),
		async (emit, signal) => {
			const run = { ...opts, signal };
			try {
				// read again now that its turn has come: what was saved while it waited counts
				const outcome = await runnerOf(target, id, runners)(run, emit);
				if (opts.recovery) invalidateListings();
				else announce(target, name, outcome, id);
				if (outcome.status !== 'ok') throw new DeployFailed(outcome);
				return outcome;
			} finally {
				for (const fn of deployHooks.settled) fn(target, id);
				// the archive has done its part, whatever became of the deploy
				if (opts.archivePath) await dropArchive(opts.archivePath, a);
			}
		},
		{ exclusive: true, cancellable: !opts.recovery, urgent: opts.kind === 'rollback' }
	);
}

function runnerOf(
	target: DeployTarget,
	id: string,
	runners: Runners
): (opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome> {
	const gone = () => new Error(`${target} not found`);
	return async (opts, emit) => {
		if (target === 'stack') return (runners.stack ?? builtStacks().run)(id, opts, emit);
		if (target === 'app') {
			const row = getApp(id);
			if (!row) throw gone();
			return runners.app(row, opts, emit);
		}
		const row = getSite(id);
		if (!row) throw gone();
		return runners.site(row, opts, emit);
	};
}

/** A stack is not deployed while it is started, stopped or removed by hand. */
function needOtherIdle(target: DeployTarget, id: string): void {
	if (target !== 'stack') return;
	const kind = builtStacks().otherJob(id);
	const running = runningJob(kind);
	if (running) throw new JobConflictError(kind, running.id);
}

/** Removes an uploaded archive; only ever a file in the folder they wait in. */
async function dropArchive(path: string, a: AgentLike): Promise<void> {
	if (!path.startsWith(`${DEPLOY_UPLOADS}/`)) return;
	await a.call('fs.delete', { paths: [path], recursive: false }).catch(() => undefined);
}

export class DeployFailed extends Error {
	constructor(public readonly outcome: DeployOutcome) {
		super(outcome.error ?? outcome.status);
		this.name = 'DeployFailed';
	}
}

/** Streams an uploaded archive to the folder they wait in and starts the archive deploy. */
export async function uploadAndDeploy(
	target: DeployTarget,
	id: string,
	body: ReadableStream<Uint8Array>,
	meta: { name: string; size: number; actor: string },
	deps: {
		upload?: typeof uploadFromBody;
		start?: typeof startDeploy;
		agent?: AgentLike;
		/** Throws when no deploy of this target can begin now; tests give their own. */
		ready?: (target: DeployTarget, id: string) => void;
	} = {}
): Promise<Job> {
	const a = deps.agent ?? agent;
	// Before the first byte is read: an archive of gigabytes was received whole and only then told
	// that a deploy runs or that its target is gone.
	(deps.ready ?? deployable)(target, id);
	const path = archivePath(target, id, archiveName.parse(meta.name));
	const dir = uploadsDir(target, id);
	// made by root for root alone; a folder that is already there keeps what it is
	await a.call('fs.mkdir', { path: dir, mode: 0o700 });
	await a.call('fs.chmod', { path: DEPLOY_UPLOADS, mode: 0o700, recursive: false });
	await a.call('fs.chmod', { path: dir, mode: 0o700, recursive: false });
	await sweepUploads(dir, a);
	await (deps.upload ?? uploadFromBody)(body, { path, size: meta.size, overwrite: false });
	try {
		return (deps.start ?? startDeploy)(target, id, {
			kind: 'archive',
			actor: meta.actor,
			archivePath: path
		});
	} catch (e) {
		// no deploy began (one is running): nothing would ever remove it
		await dropArchive(path, a);
		throw e;
	}
}

/** Throws when the target is gone, is being deleted, or has a deploy running or waiting. */
export function deployable(target: DeployTarget, id: string): void {
	if (targetName(target, id) === undefined) throw new Error(`${target} not found`);
	if (target !== 'stack' && runningJob(deleteJobKind(target, id)))
		throw new Error(m.deploy_error_deleting());
	const kind = deployJobKind(target, id);
	const running = runningJob(kind);
	if (running) throw new JobConflictError(kind, running.id);
}

/**
 * Panel start and every night: archives no deploy will take any more. One whose job was cancelled
 * while it waited in the line, or whose panel ended before the job began, was removed only when the
 * next archive for the same target came. Returns how many files went.
 */
export async function sweepDeployUploads(a: AgentLike = agent): Promise<number> {
	const top = await a.call('fs.list', { path: DEPLOY_UPLOADS, hidden: true }).catch(() => null);
	let gone = 0;
	for (const d of top?.entries ?? []) {
		const named = /^(app|site)-(.+)$/.exec(d.name);
		if (d.type !== 'dir' || !named) continue;
		// its deploy runs or waits: the archive is in use
		if (runningJob(deployJobKind(named[1] as DeployTarget, named[2]))) continue;
		const dir = `${DEPLOY_UPLOADS}/${d.name}`;
		const listed = await a.call('fs.list', { path: dir, hidden: true }).catch(() => null);
		const files = (listed?.entries ?? []).filter((e) => e.type === 'file');
		for (let i = 0; i < files.length; i += 500) {
			const paths = files.slice(i, i + 500).map((e) => `${dir}/${e.name}`);
			await a.call('fs.delete', { paths, recursive: false }).then(
				() => (gone += paths.length),
				(err: unknown) => log.warn({ err, dir }, 'deploy: waiting archives not removed')
			);
		}
	}
	return gone;
}

/** Archives of this target that no deploy took: the panel ended between the upload and its job. */
async function sweepUploads(dir: string, a: AgentLike, now = Date.now()): Promise<void> {
	const listed = await a.call('fs.list', { path: dir, hidden: true }).catch(() => null);
	const old = (listed?.entries ?? [])
		.filter((e) => e.type === 'file' && now - Date.parse(e.mtime) > UPLOAD_KEPT_MS)
		.map((e) => `${dir}/${e.name}`);
	if (old.length > 0)
		await a.call('fs.delete', { paths: old, recursive: false }).catch(() => undefined);
}
