import { fetchGit } from '#lib/server/apps/deploy-release.js';
// Static site deploys: /srv/sites/<id>/{releases,shared,uploads} owned by the `caddy` user, a fresh
// release per deploy (git clone or uploaded archive), an atomic `current` switch and a short history
// for rollbacks. Caddy's file_server follows the `current` symlink, so no reload is needed.
import { errMessage } from '#lib/shared/error-message.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { and, desc, eq } from 'drizzle-orm';
import { agent as realAgent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy, site } from '#lib/server/db/schema.js';
import { sourceSchema, type AppSource } from '#lib/server/apps/source.js';
import { makeStepRunner, pruneStep, switchSteps } from '#lib/server/apps/deploy-steps.js';
import {
	extractArchive,
	failedReleases,
	latest,
	refusedDeploy,
	newestRelease,
	nextReleaseName
} from '#lib/server/apps/deploy-release.js';
import { cappedLog } from '#lib/server/apps/deploy-context.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { DeployKind, DeployOutcome } from '#lib/server/apps/deploy-context.js';
import { generateDeployKey } from '#lib/server/apps/deploy-key.js';
import { siteMirrorId } from '#lib/server/git/git-access.js';
import { RUN_CUT } from '#lib/server/platform/job-store.js';
import { SITES_DIR } from '#lib/server/sites/sites.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';
import { buildRelease, halfBuilt, siteBuild } from '#lib/server/sites/site-build.js';
import * as m from '#lib/paraglide/messages.js';

export const SITE_USER = 'caddy';

export const siteDir = (id: string) => `${SITES_DIR}/${id}`;

export function siteSource(row: Pick<SiteRow, 'source'>): AppSource | null {
	return row.source ? sourceSchema.parse(JSON.parse(row.source)) : null;
}

export function setSiteSource(id: string, source: AppSource | null, db: Db = getDb()): void {
	db.update(site)
		.set({ source: source ? JSON.stringify(source) : null, updatedAt: new Date().toISOString() })
		.where(eq(site.id, id))
		.run();
}

/** Release directory of the last successful deploy, if any. */
export function currentSiteRelease(id: string, db: Db = getDb()): string | null {
	const row = db
		.select({ releaseDir: deploy.releaseDir })
		.from(deploy)
		.where(and(eq(deploy.targetKind, 'site'), eq(deploy.targetId, id), eq(deploy.status, 'ok')))
		.orderBy(desc(deploy.id))
		.get();
	return row?.releaseDir ?? null;
}

/**
 * At the start of the panel: the last deploy of a site that was cut after its files had gone live
 * was written down as failed. The visitors saw the new release while the panel, and with it the
 * backup, went on with the one before. The folder that is served says which it is.
 */
export async function settleCutSiteDeploys(
	deps: { db?: Db; agent?: AgentLike } = {}
): Promise<string[]> {
	const db = deps.db ?? getDb();
	const settled: string[] = [];
	for (const row of listSites(db)) {
		const last = db
			.select()
			.from(deploy)
			.where(and(eq(deploy.targetKind, 'site'), eq(deploy.targetId, row.id)))
			.orderBy(desc(deploy.id))
			.get();
		if (last?.status !== 'failed' || last.error !== RUN_CUT || !last.releaseDir) continue;
		const { paths } = await (deps.agent ?? realAgent).call('fs.realpath', {
			paths: [`${siteDir(row.id)}/current`]
		});
		const live = paths[0];
		if (live !== last.releaseDir && !live?.startsWith(`${last.releaseDir}/`)) continue;
		db.update(deploy).set({ status: 'ok', error: null }).where(eq(deploy.id, last.id)).run();
		settled.push(row.id);
	}
	return settled;
}

/** The folder of the repository a release of the site was deployed with. */
export function releaseFolder(id: string, releaseDir: string, db: Db): string {
	const row = db
		.select({ rootDir: deploy.rootDir })
		.from(deploy)
		.where(
			and(
				eq(deploy.targetKind, 'site'),
				eq(deploy.targetId, id),
				eq(deploy.releaseDir, releaseDir),
				eq(deploy.status, 'ok')
			)
		)
		.orderBy(deploy.id)
		.get();
	return row?.rootDir ?? '';
}

export async function provisionSite(row: SiteRow, agent: AgentLike = realAgent): Promise<void> {
	const dir = siteDir(row.id);
	for (const sub of ['', '/releases', '/shared', '/shared/.ssh']) {
		await agent.call('fs.mkdir', { path: `${dir}${sub}` }).catch(() => undefined);
	}
	await agent.call('fs.chown', { path: dir, user: SITE_USER, group: SITE_USER, recursive: true });
	await agent.call('fs.chmod', { path: `${dir}/shared/.ssh`, mode: 0o700, recursive: false });
}

export async function ensureSiteDeployKey(
	row: SiteRow,
	db: Db = getDb(),
	agent: AgentLike = realAgent
): Promise<string> {
	const source = siteSource(row);
	if (!source || source.kind !== 'git') throw new Error('not a git source');
	if (source.publicKey) return source.publicKey;
	const pub = await generateDeployKey(agent, SITE_USER, siteDir(row.id));
	setSiteSource(row.id, { ...source, publicKey: pub }, db);
	return pub;
}

export type SiteDeployOptions = {
	kind: DeployKind;
	actor: string;
	archivePath?: string;
	releaseDir?: string;
	emit?: (line: string) => void;
	signal?: AbortSignal;
};

/**
 * The web server follows links: one in the repository or archive that leads out of the release would
 * put other files of the server on the site, and one that ends at a name the site does not serve
 * (`page.txt -> .env`) would serve it under another name.
 */
async function assertOwnFiles(agent: AgentLike, releaseDir: string): Promise<void> {
	const { links } = await agent.call(
		'fs.strayLinks',
		{ path: releaseDir, site: true },
		{ timeoutMs: 120_000 }
	);
	if (links.length > 0)
		throw new Error(
			m.sites_error_links({ list: links.map((l) => `${l.path} → ${l.target}`).join(', ') })
		);
}

/** The chosen folder of a release: a link on the way there would publish another one of the server. */
async function assertFolder(agent: AgentLike, releaseDir: string, folder: string): Promise<void> {
	const published = `${releaseDir}/${folder}`;
	const { paths } = await agent.call('fs.realpath', { paths: [releaseDir, published] });
	const st = await agent.call('fs.stat', { path: published }).catch(() => null);
	if (st?.type !== 'dir' || paths[1] !== `${paths[0]}/${folder}`)
		throw new Error(m.sites_error_folder_missing({ folder }));
}

/**
 * After a deploy that failed: true when the new release is what is served all the same. The switch
 * is the last thing that can fail, and it can fail after it was made: the answer lost with the
 * connection. The folder `current` shows is what is served, so the link is read before the new
 * release is removed (before: it was removed unread, and the site was left without files).
 */
async function servedAnyway(
	agent: AgentLike,
	{ dir, releaseDir, built }: { dir: string; releaseDir: string; built: boolean },
	emit: (line: string) => void
): Promise<boolean> {
	const live = await agent.call('fs.realpath', { paths: [`${dir}/current`] }).then(
		(r) => r.paths[0] ?? null,
		() => null
	);
	if (live === null) {
		emit('-- the link could not be read: the new release stays, a later deploy removes it');
		return false;
	}
	if (live === releaseDir || live.startsWith(`${releaseDir}/`)) {
		emit('-- the new release is what is served: the switch had been made');
		return true;
	}
	for (const path of [releaseDir, ...(built ? halfBuilt(releaseDir) : [])])
		await agent
			.call('fs.delete', { paths: [path], recursive: true, below: dir }, { timeoutMs: 300_000 })
			.catch(() => undefined);
	return false;
}

export async function runSiteDeploy(
	row: SiteRow,
	opts: SiteDeployOptions,
	deps: { agent?: AgentLike; db?: Db; now?: () => Date } = {}
): Promise<DeployOutcome> {
	const agent = deps.agent ?? realAgent;
	const db = deps.db ?? getDb();
	const now = deps.now ?? (() => new Date());
	const dir = siteDir(row.id);
	const refused = await refusedDeploy({ kind: 'site', id: row.id, dir }, opts, { agent, db, now });
	if (refused) return refused;
	const source = siteSource(row);
	const { emit, text: logText } = cappedLog(opts.emit);
	/** What is live before this deploy: never pruned by it. */
	const before = currentSiteRelease(row.id, db);
	const releaseDir =
		opts.kind === 'rollback'
			? opts.releaseDir!
			: `${dir}/releases/${nextReleaseName(now(), latest(before, newestRelease('site', row.id, db)))}`;
	// an older release publishes the folder it was deployed with, whatever the site uses now
	const build = opts.kind === 'git' || opts.kind === 'archive' ? siteBuild(row) : null;
	// a release that was built holds the output alone
	const folder = build
		? ''
		: opts.kind === 'rollback'
			? releaseFolder(row.id, releaseDir, db)
			: opts.kind === 'git' && source?.kind === 'git'
				? (source.folder ?? '')
				: '';
	const [inserted] = db
		.insert(deploy)
		.values({
			targetKind: 'site',
			targetId: row.id,
			kind: opts.kind,
			status: 'running',
			actor: opts.actor,
			startedAt: now().toISOString(),
			releaseDir,
			rootDir: folder,
			ref: source?.kind === 'git' ? source.branch : null
		})
		.returning({ id: deploy.id })
		.all();
	const id = inserted.id;
	const runSteps = makeStepRunner({ agent, user: SITE_USER, dir, emit, signal: opts.signal });
	let status: DeployOutcome['status'] = 'ok';
	let error: string | null = null;
	let commit: string | null = null;
	try {
		emit(`== deploy ${opts.kind} -> ${releaseDir}`);
		if (opts.kind === 'git') {
			if (!source || source.kind !== 'git') throw new Error('site has no git source');
			const mirror = { id: siteMirrorId(row.id), user: SITE_USER, dir };
			const work = { agent, db, emit, signal: opts.signal, runSteps };
			await fetchGit(source, mirror, releaseDir, work, (c) => (commit = c));
		} else if (opts.kind === 'archive') {
			if (!opts.archivePath) throw new Error('archive path missing');
			const to = { releaseDir, home: dir };
			await extractArchive(agent, opts.archivePath, to, SITE_USER, emit, opts.signal);
		} else {
			emit(`-- rollback to ${releaseDir}`);
		}
		if (build)
			await buildRelease(row.id, build, releaseDir, {
				agent,
				owner: SITE_USER,
				siteDir: dir,
				emit,
				signal: opts.signal
			});
		const published = folder ? `${releaseDir}/${folder}` : releaseDir;
		if (folder) await assertFolder(agent, releaseDir, folder);
		await assertOwnFiles(agent, published);
		if (opts.signal?.aborted) throw new Error('stopped');
		// from here on it is live: the last steps are not cut in the middle
		const unbroken = makeStepRunner({ agent, user: SITE_USER, dir, emit });
		await unbroken('switch', switchSteps(dir, published));
		if (opts.kind !== 'rollback')
			await unbroken('prune', [
				pruneStep(
					getMaintenance(db).appReleases,
					failedReleases('site', row.id, releaseDir, db),
					undefined,
					[releaseDir, before]
				)
			]).catch((e: Error) => emit(`-- prune skipped: ${e.message}`));
		emit('== done');
	} catch (e) {
		const stopped = opts.signal?.aborted === true;
		error = stopped ? 'stopped by the user' : errMessage(e);
		emit(`!! ${error}`);
		status = stopped ? 'cancelled' : 'failed';
		if (
			opts.kind !== 'rollback' &&
			(await servedAnyway(agent, { dir, releaseDir, built: build !== null }, emit)) &&
			!stopped
		) {
			status = 'ok';
			error = null;
		}
	}
	db.update(deploy)
		.set({ status, finishedAt: now().toISOString(), commit, log: logText(), error })
		.where(eq(deploy.id, id))
		.run();
	return { id, status, releaseDir: status === 'ok' ? releaseDir : null, commit, error };
}
