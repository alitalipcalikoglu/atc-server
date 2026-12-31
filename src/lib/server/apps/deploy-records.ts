// The record of the deploys: what the pages list, which commit is live, and what goes with an application.
import { type Db, getDb } from '#lib/server/db/index.js';
import { deploy } from '#lib/server/db/schema.js';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

export type DeployRow = typeof deploy.$inferSelect;

/** Removes deploy records (with their logs) once their release directories are gone. */
export function deleteDeployRows(ids: readonly number[], db: Db = getDb()): void {
	for (const id of ids) db.delete(deploy).where(eq(deploy.id, id)).run();
}

/** Removes every deploy record of an app or a site that is being removed. */
export function dropDeploys(kind: DeployRow['targetKind'], id: string, db: Db = getDb()): number {
	return db
		.delete(deploy)
		.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, id)))
		.run().changes;
}

/**
 * A deploy record without its log (lists ship these; the log comes by id when a dialog opens) and
 * without what only a rollback reads.
 */
export type DeploySummary = Omit<DeployRow, 'log' | 'startedWith'>;
const deploySummary = {
	id: deploy.id,
	targetKind: deploy.targetKind,
	targetId: deploy.targetId,
	kind: deploy.kind,
	status: deploy.status,
	actor: deploy.actor,
	startedAt: deploy.startedAt,
	finishedAt: deploy.finishedAt,
	releaseDir: deploy.releaseDir,
	rootDir: deploy.rootDir,
	commit: deploy.commit,
	ref: deploy.ref,
	error: deploy.error,
	switchedAt: deploy.switchedAt,
	wasRunning: deploy.wasRunning,
	dbChange: deploy.dbChange
};
/** As `limit` of listDeploySummaries: every record. */
export const ALL_DEPLOYS = 10_000;
export function listDeploySummaries(
	targetId: string,
	limit = 20,
	db: Db = getDb(),
	targetKind?: DeployRow['targetKind']
): DeploySummary[] {
	return db
		.select(deploySummary)
		.from(deploy)
		.where(
			targetKind
				? and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind))
				: eq(deploy.targetId, targetId)
		)
		.orderBy(desc(deploy.id))
		.limit(limit)
		.all();
}
/**
 * What the releases tab counts about the deploys of one target, asked of the database: how many
 * failed, and which of the folders that are on the disk have a record (and a failed one). The tab
 * read every record for this, up to 10 000 of them on each visit and each live reload;
 * the folders on the disk are a handful.
 */
export function deployCounts(
	targetId: string,
	targetKind: DeployRow['targetKind'],
	dirsOnDisk: readonly string[],
	db: Db = getDb()
): { failed: number; knownDirs: Set<string>; failedDirs: Set<string> } {
	const mine = and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind));
	const failed =
		db
			.select({ n: sql<number>`count(*)` })
			.from(deploy)
			.where(and(mine, eq(deploy.status, 'failed')))
			.get()?.n ?? 0;
	const knownDirs = new Set<string>();
	const failedDirs = new Set<string>();
	// in pieces: a statement takes a limited number of values
	for (let i = 0; i < dirsOnDisk.length; i += 500) {
		const rows = db
			.selectDistinct({ dir: deploy.releaseDir, status: deploy.status })
			.from(deploy)
			.where(and(mine, inArray(deploy.releaseDir, dirsOnDisk.slice(i, i + 500))))
			.all();
		for (const r of rows) {
			if (r.dir === null) continue;
			knownDirs.add(r.dir);
			if (r.status === 'failed') failedDirs.add(r.dir);
		}
	}
	return { failed, knownDirs, failedDirs };
}
/** A script that pulled moved the live release to another commit: the deploy that made it says so. */
export function setReleaseCommit(releaseDir: string, commit: string, db: Db = getDb()): void {
	db.update(deploy)
		.set({ commit })
		.where(and(eq(deploy.releaseDir, releaseDir), eq(deploy.status, 'ok')))
		.run();
}

/** What the last successful deploy that started the app started (its `-- start:` log line), or null. */
export function lastStartedWith(appId: string, db: Db = getDb()): string | null {
	const rows = db
		.select({ log: deploy.log })
		.from(deploy)
		.where(and(eq(deploy.targetId, appId), eq(deploy.targetKind, 'app'), eq(deploy.status, 'ok')))
		.orderBy(desc(deploy.id))
		.limit(10)
		.all();
	for (const { log } of rows) {
		const line = log?.split('\n').find((l) => l.startsWith('-- start: '));
		const what = line?.slice('-- start: '.length).trim();
		if (what && !what.startsWith('off')) return what;
	}
	return null;
}

/**
 * The commit that runs: that of the newest good deploy, or of the one that made the release it went
 * back to. After a going back the last commit deployed was taken for it: "up to date", and a push
 * sent again was passed over as deployed already. Null when it is not known.
 */
export function liveCommit(
	targetId: string,
	targetKind: DeployRow['targetKind'],
	db: Db = getDb()
): string | null {
	const good = and(
		eq(deploy.targetId, targetId),
		eq(deploy.targetKind, targetKind),
		eq(deploy.status, 'ok')
	);
	const newest = db
		.select({ commit: deploy.commit, releaseDir: deploy.releaseDir })
		.from(deploy)
		.where(good)
		.orderBy(desc(deploy.id))
		.limit(1)
		.get();
	if (!newest || newest.commit || !newest.releaseDir) return newest?.commit ?? null;
	return (
		db
			.select({ commit: deploy.commit })
			.from(deploy)
			.where(and(good, eq(deploy.releaseDir, newest.releaseDir), isNotNull(deploy.commit)))
			.orderBy(desc(deploy.id))
			.limit(1)
			.get()?.commit ?? null
	);
}
/** The release folder a real path lies in; null for one that is in none. */
export function releaseOf(dir: string, real: string): string | null {
	const base = `${dir}/releases/`;
	const name = real.startsWith(base) ? real.slice(base.length).split('/')[0] : '';
	return name ? base + name : null;
}
/** One deploy's log and the fields its dialog shows. */
export function deployLog(
	id: number,
	db: Db = getDb()
): Pick<DeployRow, 'id' | 'targetKind' | 'targetId' | 'log'> | undefined {
	return db
		.select({
			id: deploy.id,
			targetKind: deploy.targetKind,
			targetId: deploy.targetId,
			log: deploy.log
		})
		.from(deploy)
		.where(eq(deploy.id, id))
		.get();
}

export function listDeploys(
	targetId: string,
	limit = 20,
	db: Db = getDb(),
	targetKind?: DeployRow['targetKind']
): DeployRow[] {
	return db
		.select()
		.from(deploy)
		.where(
			targetKind
				? and(eq(deploy.targetId, targetId), eq(deploy.targetKind, targetKind))
				: eq(deploy.targetId, targetId)
		)
		.orderBy(desc(deploy.id))
		.limit(limit)
		.all();
}

/** The release at `releaseDir` when it was deployed here and went well: what can be gone back to. */
export function deployedRelease(
	target: 'app' | 'site',
	id: string,
	dir: string,
	releaseDir: string
): string | null {
	const known = listDeploySummaries(id, 50, undefined, target).some(
		(d) => d.status === 'ok' && d.releaseDir === releaseDir
	);
	return known && releaseDir.startsWith(`${dir}/releases/`) ? releaseDir : null;
}

/** A deploy as the history of a page shows it. */
export const deployView = (d: DeploySummary) => ({
	id: d.id,
	kind: d.kind,
	status: d.status,
	actor: d.actor,
	startedAt: d.startedAt,
	finishedAt: d.finishedAt,
	releaseDir: d.releaseDir,
	commit: d.commit,
	error: d.error
});
