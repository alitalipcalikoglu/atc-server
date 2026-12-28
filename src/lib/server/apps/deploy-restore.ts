// The release records of an app or a site while it is brought back from a backup.
import { and, desc, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '#lib/server/db/index.js';
import { deploy, deployHook } from '#lib/server/db/schema.js';

type Target = 'app' | 'site';
const of = (kind: Target, id: string) => and(eq(deploy.targetKind, kind), eq(deploy.targetId, id));

/** The records of `id` go under the name `aside`; those of the backup take their place. */
export function setDeploysAside(
	t: DbOrTx,
	kind: Target,
	id: string,
	aside: string,
	rows: readonly (typeof deploy.$inferSelect)[]
): void {
	t.update(deploy).set({ targetId: aside }).where(of(kind, id)).run();
	// new numbers: the old ones may be taken by now
	for (const row of rows)
		t.insert(deploy)
			.values({ ...row, id: undefined })
			.run();
}

export const dropDeploys = (db: Db, kind: Target, id: string): void =>
	void db.delete(deploy).where(of(kind, id)).run();

/**
 * The journal's step: the release records set aside come back, the restore's go. Marked done in
 * the same transaction (`done`): a second run would take the ones that came back for the
 * restore's and delete them.
 */
export function deploysBack(
	kind: Target,
	id: string,
	aside: string,
	db: Db,
	done: () => void = () => undefined
): void {
	db.transaction((tx) => {
		done();
		tx.delete(deploy)
			.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, id)))
			.run();
		tx.update(deploy)
			.set({ targetId: id })
			.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, aside)))
			.run();
	});
}
/** The record of the release the backup brings; the others have no files any more. */
export const liveDeploy = (kind: Target, id: string, releaseDir: string | null, db: Db) =>
	releaseDir === null
		? []
		: db
				.select()
				.from(deploy)
				.where(
					and(
						eq(deploy.targetKind, kind),
						eq(deploy.targetId, id),
						eq(deploy.status, 'ok'),
						eq(deploy.releaseDir, releaseDir)
					)
				)
				.orderBy(desc(deploy.id))
				.limit(1)
				.all();

/** The address a repository calls after a push, as it was; not known as one the panel added. */
export const insertHook = (t: DbOrTx, row: typeof deployHook.$inferSelect): void =>
	void t
		.insert(deployHook)
		.values({ ...row, githubHookId: null })
		.run();
