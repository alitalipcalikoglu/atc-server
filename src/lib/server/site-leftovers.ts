// Files of deleted sites that may still be on the disk. A site's record goes before its files (a
// config Caddy refuses must keep the site), and the job that deletes the files can be stopped or
// cut by a restart of the panel: the folder then stayed, shown nowhere, and a static site made
// under the same name later took it over and published the old site's content on its own domain
// (audit 2026-12-23). The name is written down before the record goes and crossed out when the
// files are gone; what is still written down is removed at panel start, every night, and before
// a new site takes the name.
import { agent as realAgent } from '#lib/server/agent/client.js';
import { deleteJobKind } from '#lib/server/deploy-jobs.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { mirrorDir, removeMirror, siteMirrorId } from '#lib/server/git-access.js';
import { runningJob } from '#lib/server/jobs.js';
import { removeGone } from '#lib/server/remove-files.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { getSite } from '#lib/server/sites.js';
import { siteDir } from '#lib/server/site-deploy.js';

type Agent = Pick<typeof realAgent, 'call'>;

export const siteLeftovers = (db: Db = getDb()): string[] =>
	getSetting('site_leftovers', db)?.ids ?? [];

export function noteLeftover(id: string, db: Db = getDb()): void {
	const ids = siteLeftovers(db);
	if (!ids.includes(id)) setSetting('site_leftovers', { ids: [...ids, id] }, db);
}
export function clearLeftover(id: string, db: Db = getDb()): void {
	const ids = siteLeftovers(db);
	if (ids.includes(id)) setSetting('site_leftovers', { ids: ids.filter((x) => x !== id) }, db);
}

/** Removes what a site kept on the disk: its mirror of the repository and its folder. */
export async function removeSiteFiles(
	id: string,
	a: Agent = realAgent,
	opts: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<void> {
	await removeMirror(siteMirrorId(id), a);
	await removeGone(a, siteDir(id), { recursive: true, ...opts });
}
/** The paths `removeSiteFiles` removes, for a message that names them. */
export const siteFilePaths = (id: string): string[] => [mirrorDir(siteMirrorId(id)), siteDir(id)];

/**
 * Before a new site takes `id`: files a deleted site of that name left go first. Throws when they
 * cannot be removed, so the new site is not made on top of them.
 */
export async function freeSiteName(
	id: string,
	a: Agent = realAgent,
	db: Db = getDb()
): Promise<void> {
	if (!siteLeftovers(db).includes(id)) return;
	await removeSiteFiles(id, a, { timeoutMs: 600_000 });
	clearLeftover(id, db);
}

/** Removes what is still written down and belongs to no site and no running delete. */
export async function sweepSiteLeftovers(
	a: Agent = realAgent,
	db: Db = getDb()
): Promise<{ removed: string[]; failed: string[] }> {
	const removed: string[] = [];
	const failed: string[] = [];
	for (const id of siteLeftovers(db)) {
		if (runningJob(deleteJobKind('site', id))) continue;
		// a site has the name again: it was made after the files went (freeSiteName)
		if (getSite(id, db)) {
			clearLeftover(id, db);
			continue;
		}
		try {
			await removeSiteFiles(id, a, { timeoutMs: 600_000 });
			clearLeftover(id, db);
			removed.push(id);
		} catch {
			failed.push(id);
		}
	}
	return { removed, failed };
}
