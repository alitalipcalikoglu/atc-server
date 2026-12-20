// Puts one item of an opened backup back where it belongs: checks first, the current one is set
// aside, the one from the backup takes its place with its records and links, and only when it works
// is the old one deleted. Anything that fails on the way brings the old state back.
import { withArchive } from '#lib/server/archive.js';
import { getRepo } from '#lib/server/backup-repos.js';
import {
	agentOf,
	listSnapshots,
	recorded,
	type AgentLike,
	type BackupRunRow
} from '#lib/server/backups.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { releaseName } from '#lib/server/deploy.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import { invalidateListings } from '#lib/server/files-view.js';
import { defaultAgent, defaultRunners, type RestoreContext } from '#lib/server/restore-context.js';
import { restoreDatabaseItem, restoreDockerItem } from '#lib/server/restore-docker.js';
import { restoreApp, restoreSite } from '#lib/server/restore-files.js';
import { restorePanelPart } from '#lib/server/restore-panel.js';
import { Undo } from '#lib/server/undo.js';
import { PANEL_PARTS, type RestoreKind } from '#lib/restore.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import type { Runners } from '#lib/server/deploy-jobs.js';
import * as m from '#lib/paraglide/messages.js';

/**
 * What was saved together with a file snapshot: a backup starts with the files, then the databases
 * and Docker follow until the next one starts. Repositories may be shared by several servers.
 */
export function sameBackup(all: readonly ResticSnapshot[], filesId: string): ResticSnapshot[] {
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	const files = all.find((s) => s.id === filesId);
	if (!files) return [];
	const ours = all.filter((s) => s.hostname === files.hostname);
	const next = Math.min(
		...ours.filter((s) => s.tags.includes('files') && at(s) > at(files)).map(at)
	);
	return ours.filter((s) => !s.tags.includes('files') && at(s) >= at(files) && at(s) < next);
}

/**
 * The file snapshot a Docker snapshot is put back through: its backup holds what the stack or
 * container looked like. Null when there is none, or when the same backup has a newer copy of the
 * same data, because that newer one is what a restore takes.
 */
export function wholeBackupOf(
	all: readonly ResticSnapshot[],
	snapshot: ResticSnapshot
): ResticSnapshot | null {
	const at = (s: ResticSnapshot) => Date.parse(s.time);
	const files = all
		.filter(
			(s) => s.hostname === snapshot.hostname && s.tags.includes('files') && at(s) <= at(snapshot)
		)
		.reduce<ResticSnapshot | null>((best, s) => (best && at(best) >= at(s) ? best : s), null);
	if (!files) return null;
	const same = (s: ResticSnapshot) =>
		s.tags.length === snapshot.tags.length && snapshot.tags.every((t) => s.tags.includes(t));
	return sameBackup(all, files.id).some((s) => same(s) && at(s) > at(snapshot)) ? null : files;
}

const work: Record<RestoreKind, (ctx: RestoreContext, id: string) => Promise<void>> = {
	site: restoreSite,
	app: restoreApp,
	database: restoreDatabaseItem,
	docker: restoreDockerItem,
	panel: (ctx, id) => {
		const part = PANEL_PARTS.find((p) => p === id);
		if (!part) throw new Error(m.restore_error_gone());
		return restorePanelPart(ctx, part);
	}
};

type Deps = { db?: Db; agent?: AgentLike; runners?: Runners; now?: () => Date };
export const RESTORE_ITEM_JOB = 'backup.restore-item';

export function restoreItem(
	run: BackupRunRow,
	item: { kind: RestoreKind; id: string; newerImages?: boolean },
	actor: string,
	deps: Deps = {}
): Job {
	const db = deps.db ?? getDb();
	const now = deps.now ?? (() => new Date());
	const a = deps.agent ?? defaultAgent;
	const restic = agentOf(deps);
	return startJob(
		RESTORE_ITEM_JOB,
		(emit, signal) =>
			withArchive(
				run,
				async (archive) => {
					const repo = run.repoId ? getRepo(run.repoId, db) : null;
					const needsRepo = item.kind === 'database' || item.kind === 'docker';
					const all =
						needsRepo && repo ? await listSnapshots(repo, [], { db, agent: deps.agent }) : [];
					const undo = new Undo();
					const ctx: RestoreContext = {
						archive,
						db,
						a,
						restic,
						repo,
						snapshots: sameBackup(all, run.snapshotId ?? ''),
						actor,
						newerImages: item.newerImages ?? false,
						stamp: releaseName(now()),
						emit,
						undo,
						finish: [],
						runners: deps.runners ?? defaultRunners
					};
					const kind = `place:${item.kind}:${item.id}`;
					const { result } = await recorded(
						{ db, now, signal },
						run.repoId ?? '',
						kind,
						'manual',
						async () => {
							try {
								await work[item.kind](ctx, item.id);
							} catch (e) {
								emit(`!! ${e instanceof Error ? e.message : String(e)}`);
								const failed = await undo.rollback(emit);
								if (failed.length)
									throw new Error(
										m.restore_error_undo({
											error: e instanceof Error ? e.message : String(e),
											steps: failed.join('; ')
										}),
										{ cause: e }
									);
								throw e;
							} finally {
								invalidateListings();
							}
							for (const step of ctx.finish)
								await step().catch((e: unknown) =>
									emit(`-- cleanup: ${e instanceof Error ? e.message : String(e)}`)
								);
							return { result: { ok: true }, record: { snapshotId: run.snapshotId } };
						}
					);
					emit('== done');
					return result;
				},
				a
			),
		{ exclusive: true }
	);
}
