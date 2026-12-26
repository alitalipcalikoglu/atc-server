// What is done with the releases of an application: a deploy, a way back, a script, and what is deleted.
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { type AppOutcome, guarded, invalid, ownApp } from '#lib/server/apps/action-outcome.js';
import { cacheInUse, clearCaches } from '#lib/server/apps/app-caches.js';
import { listPackageScripts, startScript } from '#lib/server/apps/app-scripts.js';
import {
	ALL_DEPLOYS,
	deleteDeployRows,
	listDeploySummaries,
	liveCommit
} from '#lib/server/apps/deploy-records.js';
import { type AppRow, appSource, currentRoot } from '#lib/server/apps/apps.js';
import { startDeploy } from '#lib/server/apps/deploy-jobs.js';
import { remoteHead } from '#lib/server/apps/deploy-steps.js';
import {
	isReleaseDir,
	listReleaseDirs,
	orphanDirs,
	removeReleaseDirs
} from '#lib/server/apps/release-dirs.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { accountAccess } from '#lib/server/git/git-access.js';
import { refusedAs, startAudited } from '#lib/server/platform/action-kit.js';
import { audit } from '#lib/server/platform/audit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';

/** Remote head of the branch against the last commit that was deployed successfully. */
export async function checkAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const source = appSource(row);
	if (source.kind !== 'git') return { kind: 'check', ok: false, error: m.apps_deploy_no_source() };
	const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000));
	let head: string | null;
	try {
		head = await Promise.race([
			remoteHead(agent, {
				user: row.user,
				dir: row.dir,
				source,
				access: accountAccess(source)
			}),
			timeout
		]);
	} catch {
		head = null;
	}
	const deployed = liveCommit(row.id, 'app');
	audit(signedIn(event).username, 'apps.check', row.id, undefined, event.getClientAddress());
	return { kind: 'check', ok: true, head, deployed };
}

function startAppDeploy(
	event: RequestEvent,
	row: AppRow,
	kind: 'git' | 'rollback',
	releaseDir?: string
): AppOutcome {
	const actor = signedIn(event).username;
	try {
		const job = startDeploy('app', row.id, { kind, actor, releaseDir });
		audit(
			actor,
			`apps.deploy.${kind}`,
			row.id,
			{ job: job.id, releaseDir },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: m.apps_deploy_running(), reason: 'conflict' };
		return { kind, ok: false, error: errText(err) };
	}
}

/** Runs one package.json script of the current release; the form names the script. */
export async function runScriptAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ script: z.string().trim().min(1).max(64) }).strict()
	);
	if (!parsed.data) return invalid('script');
	const script = parsed.data.script;
	const release = currentRoot(row);
	if (!release) return { kind: 'script', ok: false, error: m.apps_scripts_missing() };
	const scripts = await listPackageScripts(release);
	if (!scripts.some((s) => s.name === script))
		return { kind: 'script', ok: false, error: m.apps_scripts_missing() };
	return startAudited(
		event,
		'apps',
		'script',
		row.id,
		() => startScript(row, release, script),
		m.apps_scripts_running(),
		{ script }
	);
}

export function deployAction(event: RequestEvent): AppOutcome {
	requireSudo(event);
	const row = ownApp(event.params.id);
	if (appSource(row).kind !== 'git') return refusedAs('conflict', 'git', m.apps_deploy_no_source());
	return startAppDeploy(event, row, 'git');
}

export async function rollbackAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(
		event.request,
		z.object({ releaseDir: z.string().max(500) }).strict()
	);
	// only a release this app deployed successfully can be switched back to
	const known = parsed.data
		? listDeploySummaries(row.id, 50, undefined, 'app').find(
				(d) =>
					d.status === 'ok' &&
					d.releaseDir === parsed.data.releaseDir &&
					d.releaseDir.startsWith(`${row.dir}/releases/`)
			)
		: undefined;
	if (!known) return invalid('rollback');
	return startAppDeploy(event, row, 'rollback', known.releaseDir!);
}

const releaseDirSchema = z.object({ releaseDir: z.string().max(500) }).strict();

/** Removes one release directory and the deploy records that point at it; never the live one. */
export async function deleteReleaseAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	const parsed = await parseForm(event.request, releaseDirSchema);
	if (!parsed.data) return invalid('deleteRelease');
	const dir = parsed.data.releaseDir;
	const rows = listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app').filter(
		(d) => d.releaseDir === dir
	);
	if (
		!isReleaseDir(row.dir, dir) ||
		dir === row.currentRelease ||
		rows.some((d) => d.status === 'running')
	)
		return invalid('deleteRelease');
	return guarded(event, 'deleteRelease', row.id, async () => {
		if ((await removeReleaseDirs(row, [dir])).length === 0)
			throw new Error(m.apps_release_linked());
		deleteDeployRows(rows.map((d) => d.id));
		return { releaseDir: dir, records: rows.length };
	});
}

/** Removes every failed deploy of the app together with the directory each attempt left behind. */
export async function deleteFailedReleasesAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'deleteFailedReleases', row.id, async () => {
		const all = listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app');
		const failed = all.filter((d) => d.status === 'failed');
		// a directory a later successful deploy reused (a rollback target) stays
		const keep = new Set(all.filter((d) => d.status !== 'failed').map((d) => d.releaseDir));
		const dirs = [
			...new Set(
				failed
					.map((d) => d.releaseDir)
					.filter((p): p is string => p !== null && isReleaseDir(row.dir, p))
					.filter((p) => !keep.has(p))
			)
		];
		const gone = await removeReleaseDirs(row, dirs);
		// a folder that stays keeps its record
		const stay = new Set(dirs.filter((d) => !gone.includes(d)));
		const records = failed.filter((d) => !stay.has(d.releaseDir ?? ''));
		deleteDeployRows(records.map((d) => d.id));
		return { records: records.length, dirs: gone.length };
	});
}

/** Empties what the package managers keep in the folder of the app between deploys. */
export async function clearCacheAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'clearCache', row.id, async () => {
		// a build reads the caches while it fills them
		if (cacheInUse(row)) throw new Error(m.apps_deploy_running());
		return { bytes: await clearCaches(row) };
	});
}

/** Removes the release directories no deploy record points at (interrupted runs' leftovers). */
export async function deleteOrphanDirsAction(event: RequestEvent): Promise<AppOutcome> {
	requireSudo(event);
	const row = ownApp(event.params.id);
	return guarded(event, 'deleteOrphanDirs', row.id, async () => {
		const dirs = orphanDirs(
			await listReleaseDirs(row.dir),
			listDeploySummaries(row.id, ALL_DEPLOYS, undefined, 'app'),
			row.currentRelease
		).filter((d) => isReleaseDir(row.dir, d.path));
		const gone = await removeReleaseDirs(
			row,
			dirs.map((d) => d.path)
		);
		return { dirs: gone.length };
	});
}
