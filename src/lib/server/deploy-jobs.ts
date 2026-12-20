// Deploys as panel jobs: one running deploy per target, log lines streamed through the job registry
// (`/api/jobs/[id]/stream`), the deploy row written by the pipeline itself. Archive deploys first
// receive the upload under <dir>/uploads, then run like any other deploy.
import { fakeProcessNames, fakeSetProcess } from '#lib/server/app-runtime.js';
import { getApp, appDir, type AppRow } from '#lib/server/apps.js';
import { runDeploy, type DeployKind, type DeployOutcome } from '#lib/server/deploy.js';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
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
};

export type Runners = {
	app: (row: AppRow, opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome>;
	site: (row: SiteRow, opts: DeployJobOptions, emit: (l: string) => void) => Promise<DeployOutcome>;
};
export const defaultRunners: Runners = {
	app: async (row, opts, emit) => {
		// E2E: no app listens on the port and no pm2 runs, so the health check answers 200 and the
		// in-process process table learns about the app the way pm2.start would have told it
		const fake = process.env.ATC_E2E_FAKE_STATS === '1';
		const outcome = await runDeploy(
			row,
			{ ...opts, emit },
			// nothing can crash right after the start either, so the settle wait is skipped
			fake ? { fetch: () => Promise.resolve(new Response(null, { status: 200 })), settleMs: 0 } : {}
		);
		if (fake && outcome.status === 'ok') {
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
	finished: ((target: DeployTarget, name: string, outcome: DeployOutcome) => void)[];
} = { finished: [] };
function announce(target: DeployTarget, name: string, outcome: DeployOutcome): void {
	invalidateListings(); // a deploy wrote a release directory the file tabs may be showing
	for (const fn of deployHooks.finished) {
		try {
			fn(target, name, outcome);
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
		async (emit) => {
			const outcome =
				target === 'app'
					? await runners.app(row as AppRow, opts, emit)
					: await runners.site(row as SiteRow, opts, emit);
			announce(target, row.name, outcome);
			if (outcome.status !== 'ok') throw new DeployFailed(outcome);
			return outcome;
		},
		{ exclusive: true }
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

/** The entry at `path`; null when there is none, undefined when the agent did not answer (it may
 * start after the panel at boot: a few tries). */
async function statWhenUp(a: AgentLike, path: string, retryMs: number) {
	for (let i = 0; i < 10; i++) {
		try {
			return await a.call('fs.stat', { path });
		} catch (e) {
			if (e instanceof AgentError && e.code === 'not_found') return null;
			await new Promise((r) => setTimeout(r, retryMs));
		}
	}
	return undefined;
}

/**
 * Boot: an app deploy the panel stopped in the middle may have switched `current` to its new release
 * (and started it) without checking it or recording it. The release the database holds as live goes
 * back on through an ordinary rollback job, with its start and health checked, and the half-made
 * release is removed. A deploy cut short before the switch left `current` alone: nothing to do but
 * the removal. A first deploy has nothing to go back to and is left as it is, logged. Static sites
 * switch as their last step: `current` is what they serve, so they need nothing.
 */
export async function recoverInterruptedDeploys(
	cut: readonly { targetKind: string; targetId: string; releaseDir: string }[],
	deps: {
		agent?: AgentLike;
		start?: typeof startDeploy;
		getApp?: (id: string) => AppRow | undefined;
		retryMs?: number;
	} = {}
): Promise<number> {
	const a = deps.agent ?? realAgent;
	const start = deps.start ?? startDeploy;
	const find = deps.getApp ?? ((id: string) => getApp(id));
	let recovered = 0;
	for (const d of cut) {
		if (d.targetKind !== 'app') continue;
		const row = find(d.targetId);
		if (!row) continue;
		try {
			const link = await statWhenUp(a, `${row.dir}/current`, deps.retryMs ?? 3000);
			// the agent never answered: nothing is known, nothing is changed (logged below)
			if (link === undefined) throw new Error('the agent did not answer');
			const live = link?.target ?? null;
			const want = row.currentRelease;
			if (want && live !== want) {
				log.warn(
					{ app: row.id, live, want },
					'deploy: interrupted after the switch; going back to the recorded release'
				);
				start('app', row.id, { kind: 'rollback', actor: 'system', releaseDir: want });
				recovered++;
			} else if (!want && live === d.releaseDir)
				log.warn({ app: row.id }, 'deploy: a first deploy was interrupted; nothing to go back to');
			// the half-made release is never what runs now nor what the database holds
			if (
				d.releaseDir !== want &&
				d.releaseDir !== live &&
				d.releaseDir.startsWith(`${row.dir}/releases/`)
			)
				await a
					.call('fs.delete', { paths: [d.releaseDir], recursive: true }, { timeoutMs: 120_000 })
					.catch((err: unknown) =>
						log.warn({ err, dir: d.releaseDir }, 'deploy: half-made release not removed')
					);
		} catch (err) {
			log.error({ err, app: row.id }, 'deploy: the interrupted deploy could not be put right');
		}
	}
	return recovered;
}
