// What the package managers keep in the folder of an app between its deploys. The folder is the
// home of the app's account while a deploy builds, so npm, pnpm, yarn and bun put their caches
// there: every version of every dependency ever installed, and nothing that removed one. Audit
// 2026-12-23: gigabytes for each app deployed for long, counted against its own disk limit.
import { agent } from '#lib/server/agent/client.js';
import { type AppRow, listApps } from '#lib/server/apps/apps.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { deployJobKind, type DeployTarget } from '#lib/server/apps/deploy-jobs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { buildHome, buildUser } from '#lib/server/sites/site-build.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { log } from '#lib/server/log.js';
import { getMaintenance } from '#lib/server/platform/maintenance-settings.js';
import { MB } from '#lib/maintenance.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

/**
 * Only these, by name: folders that hold nothing but what is downloaded again when it is missing.
 * Settings of the tools (`.npmrc`, `.config`) and what an app wrote itself are no part of it.
 */
export const PM_CACHES = [
	'.npm/_cacache',
	'.npm/_npx',
	'.npm/_logs',
	'.cache/yarn',
	'.cache/pnpm',
	'.cache/node/corepack',
	'.local/share/pnpm/store',
	'.bun/install/cache',
	'.yarn/berry/cache',
	'.cache/composer'
] as const;

type Target = Pick<AppRow, 'id' | 'dir' | 'user'>;
type Deps = { db?: Db; agent?: AgentLike };
/** Bytes the caches of an app take now. */
export async function cacheUsage(row: Pick<AppRow, 'dir'>, a: AgentLike = agent): Promise<number> {
	const sizes = await Promise.all(
		PM_CACHES.map((c) =>
			a.call('fs.du', { path: `${row.dir}/${c}`, files: false }, { timeoutMs: 120_000 }).then(
				(r) => r.bytes,
				(e: unknown) => {
					if (e instanceof AgentError && e.code === 'not_found') return 0;
					throw e;
				}
			)
		)
	);
	return sizes.reduce((n, b) => n + b, 0);
}

/** Whether a deploy of the app runs or waits: it reads and fills the caches. */
export const cacheInUse = (row: Pick<AppRow, 'id'>, kind: DeployTarget = 'app'): boolean =>
	runningJob(deployJobKind(kind, row.id)) !== undefined;

/**
 * Removes the caches of an app, as the app's own account: a link the account put where a cache is
 * expected is removed as a link, and nothing outside what the account may delete can go. Returns
 * the bytes freed.
 */
export async function clearCaches(row: Target, a: AgentLike = agent): Promise<number> {
	const before = await cacheUsage(row, a);
	const r = await a.call(
		'job.runSteps',
		{
			lockKey: `${row.dir}:pm-cache`,
			user: row.user,
			cwd: row.dir,
			env: {},
			path: [],
			steps: [
				{
					name: 'pm-cache',
					cmd: '/bin/rm',
					args: ['-rf', '--', ...PM_CACHES],
					timeoutMs: 1_800_000,
					okCodes: [0]
				}
			],
			stopOnError: true,
			output: 'all'
		},
		{ timeoutMs: 1_860_000 }
	);
	if (!r.ok) throw new Error('the caches of the package managers could not be removed');
	return Math.max(0, before - (await cacheUsage(row, a).catch(() => 0)));
}

/**
 * Every night: the caches of each app and of each site that is built here that take more than the limit of Settings › Maintenance are
 * removed whole (a package manager cannot shrink its cache to a size). An app that is being
 * deployed is left for the next night.
 */
export async function sweepAppCaches(deps: Deps = {}): Promise<{ cleared: number; bytes: number }> {
	const db = deps.db ?? getDb();
	const a = deps.agent ?? agent;
	const limit = getMaintenance(db).appCacheMb * MB;
	const out = { cleared: 0, bytes: 0 };
	const kept = [
		...listApps(db).map((row) => ({ row, kind: 'app' as const })),
		// a built site has an account and a home of its own for its build
		...listSites(db)
			.filter((s) => s.build !== null)
			.map(({ id }) => ({
				row: { id, dir: buildHome(id), user: buildUser(id) },
				kind: 'site' as const
			}))
	];
	for (const { row, kind } of kept) {
		if (cacheInUse(row, kind)) continue;
		try {
			if ((await cacheUsage(row, a)) <= limit || cacheInUse(row, kind)) continue;
			out.bytes += await clearCaches(row, a);
			out.cleared++;
		} catch (err) {
			log.warn({ err, [kind]: row.id }, 'maintenance: the caches of an app are not looked at');
		}
	}
	return out;
}
