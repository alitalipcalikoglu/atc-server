// What a restore keeps everybody else away from while it saves and replaces it.
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import { withPaths } from '#lib/server/apps/path-claims.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { touchesMail } from '#lib/server/backup/restore-journal.js';
import { foldersOf, concernedDatabases, type Replaced } from '#lib/server/backup/restore-scope.js';
import { withDatabase } from '#lib/server/databases/holds.js';
import type { Db } from '#lib/server/db/index.js';
import { realPathsBy } from '#lib/server/host/files.js';
import { holdMail } from '#lib/server/mail/turn.js';
import * as m from '#lib/paraglide/messages.js';

/**
 * `work` with all of `items` held at once, in the order of the guards (docs/DEVELOPMENT.md): the
 * mail server, the apps, the databases, the folders. Nothing in the panel changes them between their
 * backup and the end of the restore.
 */
export function holding<T>(
	items: readonly Replaced[],
	{ db, a }: { db: Db; a: AgentLike },
	work: () => Promise<T>
): Promise<T> {
	const within = (
		ids: readonly string[],
		hold: (id: string, then: () => Promise<T>) => Promise<T>,
		then: () => Promise<T>
	): Promise<T> =>
		ids.length === 0 ? then() : hold(ids[0], () => within(ids.slice(1), hold, then));
	// two restores never run at once, so the order among the apps does not matter
	const apps = items.filter((i) => i.kind === 'app').map((i) => i.id);
	const folders = () =>
		withPaths(
			{
				paths: foldersOf(items),
				real: realPathsBy(a),
				kind: 'still',
				refuse: (path) => new Error(m.files_error_busy({ path }))
			},
			work
		);
	const all = () =>
		within(apps, inAppTurn, () => within(concernedDatabases(items, db), withDatabase, folders));
	return items.some((i) => touchesMail(`place:${i.kind}:${i.id}`)) ? holdMail(all) : all();
}
