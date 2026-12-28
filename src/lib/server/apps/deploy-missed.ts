// Pushes whose call never got here: the panel was down or updating, or answered that it was busy.
// Most Git hosts do not send such a call again, so the panel looks at the branches itself.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getApp } from '#lib/server/apps/apps.js';
import { notePush, takePush, targetSource } from '#lib/server/apps/deploy-hooks.js';
import { builtStacks, deployRunning } from '#lib/server/apps/deploy-jobs.js';
import { remoteHead } from '#lib/server/apps/deploy-steps.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { deploy, deployHook } from '#lib/server/db/schema.js';
import { accountAccess } from '#lib/server/git/git-access.js';
import { log } from '#lib/server/log.js';
import { schedule } from '#lib/server/platform/scheduler.js';
import { SITE_USER, siteDir } from '#lib/server/sites/site-deploy.js';
import { errMessage } from '#lib/shared/error-message.js';
import { and, eq } from 'drizzle-orm';

type HookRow = typeof deployHook.$inferSelect;

/** The last commit of the branch the target is deployed from, asked of its Git server. */
export async function headOf(
	row: Pick<HookRow, 'targetKind' | 'targetId'>,
	a: AgentLike = agent
): Promise<string | null> {
	const source = targetSource(row.targetKind, row.targetId);
	if (source?.kind !== 'git') return null;
	const app = row.targetKind === 'app' ? getApp(row.targetId) : null;
	const at =
		row.targetKind === 'stack'
			? builtStacks().account(row.targetId)
			: (app ?? { user: SITE_USER, dir: siteDir(row.targetId) });
	const access = accountAccess(source);
	return remoteHead(a, { user: at.user, dir: at.dir, source, access });
}

/**
 * Deploys the branches that moved since the last look and whose commit nothing here knows. The first
 * look compares with what was there when automatic deploys were turned on (`enableHook`); only a
 * hook from before that was kept (null) takes what it finds as its beginning. Returns how many
 * pushes were found.
 */
export async function findMissedPushes(
	db: Db = getDb(),
	a: AgentLike = agent,
	head: typeof headOf = headOf
): Promise<number> {
	let found = 0;
	for (const row of db.select().from(deployHook).all()) {
		if (deployRunning(row.targetKind, row.targetId)) continue;
		const now = await head(row, a).catch((err: unknown) => {
			log.debug({ err: errMessage(err), hook: row.targetId }, 'branch not looked at');
			return null;
		});
		if (!now || now === row.seenHead) continue;
		// read again: a call may have come while the other server was asked
		const hook = db.select().from(deployHook).where(eq(deployHook.id, row.id)).get();
		if (!hook) continue;
		const known =
			hook.lastCommit === now ||
			db
				.select({ id: deploy.id })
				.from(deploy)
				.where(
					and(
						eq(deploy.targetKind, row.targetKind),
						eq(deploy.targetId, row.targetId),
						eq(deploy.commit, now)
					)
				)
				.limit(1)
				.get() !== undefined;
		const missed = row.seenHead !== null && !known;
		// both or neither: a commit marked as seen and in no line would never be looked at again
		db.transaction(() => {
			db.update(deployHook).set({ seenHead: now }).where(eq(deployHook.id, row.id)).run();
			if (missed) notePush(row.targetKind, row.targetId, db);
		});
		if (!missed) continue;
		log.info({ target: row.targetId, commit: now }, 'a push did not reach the panel: deploying it');
		takePush(hook, now, undefined, db);
		found++;
	}
	return found;
}

/** Every hour, and right after a start of the panel that was down at that minute. */
export const registerMissedPushes = (): void =>
	schedule('deploy.missed', '23 * * * *', () => findMissedPushes(), { light: true });
