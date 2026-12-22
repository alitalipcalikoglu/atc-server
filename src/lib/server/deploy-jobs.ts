// Deploys as panel jobs: one running deploy per target, log lines streamed through the job registry
// (`/api/jobs/[id]/stream`), the deploy row written by the pipeline itself. Archive deploys first
// receive the upload under <dir>/uploads, then run like any other deploy.
import { fake } from '#lib/server/fake.js';
import { fakeProcessNames, fakeSetProcess } from '#lib/server/app-runtime.js';
import { getApp, appDir, type AppRow } from '#lib/server/apps.js';
import { runDeploy, type DeployKind, type DeployOutcome } from '#lib/server/deploy.js';
import { uploadFromBody } from '#lib/server/files.js';
import { log } from '#lib/server/log.js';
import { invalidateListings } from '#lib/server/files-view.js';
import { runningJob, startJob, type Job } from '#lib/server/jobs.js';
import { runSiteDeploy, siteDir } from '#lib/server/site-deploy.js';
import { getSite, type SiteRow } from '#lib/server/sites.js';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';

export type DeployTarget = 'app' | 'site';
export const deployJobKind = (target: DeployTarget, id: string) => `deploy:${target}:${id}`;
/** The deploy of a site or an app that is running now, if any. */
export const deployRunning = (target: DeployTarget, id: string): Job | undefined =>
	runningJob(deployJobKind(target, id));

/** The job that deletes a site or an app (and everything it holds). */
export const deleteJobKind = (target: DeployTarget, id: string) => `${target}.delete:${id}`;

export const archiveName = z
	.string()
	.trim()
	.min(1)
	.max(120)
	.regex(/^[A-Za-z0-9._-]+\.(zip|tar\.gz|tgz|tar)$/, 'archive name');

export const uploadsDir = (target: DeployTarget, id: string) =>
	`${target === 'app' ? appDir(id) : siteDir(id)}/uploads`;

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
};
export const defaultRunners: Runners = {
	app: async (row, opts, emit) => {
		// E2E: no app listens on the port and no pm2 runs, so the health check answers 200 and the
		// in-process process table learns about the app the way pm2.start would have told it
		const standIn = fake();
		const outcome = await runDeploy(
			row,
			{ ...opts, emit },
			// nothing can crash right after the start either, so the settle wait is skipped
			standIn
				? { fetch: () => Promise.resolve(new Response(null, { status: 200 })), settleMs: 0 }
				: {}
		);
		if (standIn && outcome.status === 'ok') {
			const names = outcome.processNames ?? [];
			for (const stale of fakeProcessNames(row.id))
				if (!names.includes(stale)) fakeSetProcess(stale, null);
			for (const name of names) fakeSetProcess(name, 'online');
		}
		return outcome;
	},
	site: (row, opts, emit) => runSiteDeploy(row, { ...opts, emit })
};

/**
 * Starts a deploy job for an app or a site. Throws `JobConflictError` while one is running for the
 * same target. The job result is the `DeployOutcome`; a failed or rolled-back deploy still ends the
 * job with status `failed` so the UI shows it red.
 */
/** Hooks other modules (notifications) attach to; called after every finished deploy. */
export const deployHooks: {
	finished: ((target: DeployTarget, name: string, outcome: DeployOutcome, id: string) => void)[];
} = { finished: [] };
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

export function startDeploy(
	target: DeployTarget,
	id: string,
	opts: DeployJobOptions,
	runners: Runners = defaultRunners
): Job {
	const row = target === 'app' ? getApp(id) : getSite(id);
	if (!row) throw new Error(`${target} not found`);
	// its files are being deleted: a deploy would write into what goes away
	if (runningJob(deleteJobKind(target, id))) throw new Error(m.deploy_error_deleting());
	return startJob(
		deployJobKind(target, id),
		async (emit, signal) => {
			const run = { ...opts, signal };
			const outcome =
				target === 'app'
					? await runners.app(row as AppRow, run, emit)
					: await runners.site(row as SiteRow, run, emit);
			if (opts.recovery) invalidateListings();
			else announce(target, row.name, outcome, id);
			if (outcome.status !== 'ok') throw new DeployFailed(outcome);
			return outcome;
		},
		{ exclusive: true, cancellable: !opts.recovery }
	);
}

export class DeployFailed extends Error {
	constructor(public readonly outcome: DeployOutcome) {
		super(outcome.error ?? outcome.status);
		this.name = 'DeployFailed';
	}
}

/** Streams an uploaded archive to <dir>/uploads and starts the archive deploy. */
export async function uploadAndDeploy(
	target: DeployTarget,
	id: string,
	body: ReadableStream<Uint8Array>,
	meta: { name: string; size: number; actor: string },
	deps: { upload?: typeof uploadFromBody; start?: typeof startDeploy } = {}
): Promise<Job> {
	const path = archivePath(target, id, archiveName.parse(meta.name));
	await (deps.upload ?? uploadFromBody)(body, { path, size: meta.size, overwrite: false });
	return (deps.start ?? startDeploy)(target, id, {
		kind: 'archive',
		actor: meta.actor,
		archivePath: path
	});
}
