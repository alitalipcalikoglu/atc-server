// What a restore is about to replace, and what the backup before it has to hold: the thing itself and
// what it needs, whatever the plan of the backups includes. And whether it is still as it was once
// that backup is taken.
import { inArray } from 'drizzle-orm';
import { appDatabases } from '#lib/server/apps/deploy-db.js';
import { getApp, listApps } from '#lib/server/apps/apps.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { disksInside, mountTable } from '#lib/server/backup/backup-gaps.js';
import type { BackupScope } from '#lib/server/backup/backup-runs.js';
import { exists } from '#lib/server/backup/restore-context.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import type { Db } from '#lib/server/db/index.js';
import { site, stack } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { currentSiteRelease, siteDir } from '#lib/server/sites/site-deploy.js';
import type { RestoreKind } from '#lib/restore.js';
import { APPS_DIR } from '#lib/shared/paths.js';

export type Replaced = { kind: RestoreKind; id: string };

const ids = (items: readonly Replaced[], kind: RestoreKind): string[] =>
	items.filter((i) => i.kind === kind).map((i) => i.id);
const stackName = (id: string): string | undefined => /^stack:(.+)$/.exec(id)?.[1];

/** The databases a restore of these replaces, as far as they are here. */
export const replacedDatabases = (items: readonly Replaced[], db: Db): string[] => {
	const here = new Set(listDatabases(db).map((d) => d.id));
	return ids(items, 'database').filter((id) => here.has(id));
};

/** The backup before a restore of `items`; what is not on this server yet is left out. */
export async function scopeOf(
	items: readonly Replaced[],
	{ db, a }: { db: Db; a: AgentLike }
): Promise<BackupScope> {
	const apps = listApps(db).filter((x) => ids(items, 'app').includes(x.id));
	const wanted = new Set([
		...replacedDatabases(items, db),
		// an app goes back to what it was only together with the data it wrote
		...apps.flatMap((x) => appDatabases(x, db).map((d) => d.id))
	]);
	const docker = ids(items, 'docker');
	const folders = [
		...ids(items, 'site').map(siteDir),
		...ids(items, 'app').map((id) => `${APPS_DIR}/${id}`),
		...docker.flatMap((id) => stackName(id) ?? []).map((name) => `${STACKS_DIR()}/${name}`)
	];
	const there: string[] = [];
	for (const folder of folders) if (await exists(a, folder)) there.push(folder);
	const [only] = items;
	return {
		name: items.length === 1 ? `${only.kind}:${only.id}` : 'restore:all',
		// a disk in one of them is replaced with it, whether the plan knows of it or not
		folders: [...new Set([...there, ...disksInside(there, await mountTable())])],
		databases: listDatabases(db).filter((d) => wanted.has(d.id)),
		docker: new Set(docker),
		settings: items.some((i) => i.kind === 'server')
			? 'needed'
			: items.some((i) => i.kind === 'panel')
	};
}

/**
 * What a change made in the panel leaves behind on these: a deploy, saved settings, containers made
 * anew. The backup takes a while, and only what it holds may be replaced after it.
 */
export async function stateOf(items: readonly Replaced[], db: Db): Promise<string> {
	const stacks = ids(items, 'docker').flatMap((id) => stackName(id) ?? []);
	const containers = ids(items, 'docker').length > 0 ? await listContainers(true) : [];
	const pick = <T extends { id?: string; name: string; updatedAt: string }>(rows: readonly T[]) =>
		rows.map((r) => [r.id ?? r.name, r.updatedAt]);
	return JSON.stringify([
		pick(
			db
				.select()
				.from(site)
				.where(inArray(site.id, ids(items, 'site')))
				.all()
		),
		ids(items, 'site').map((id) => currentSiteRelease(id, db)),
		ids(items, 'app').map((id) => {
			const row = getApp(id, db);
			return [id, row?.updatedAt, row?.currentRelease];
		}),
		pick(db.select().from(stack).where(inArray(stack.name, stacks)).all()),
		containers
			.filter(
				(c) =>
					stacks.includes(c.composeProject ?? '') ||
					ids(items, 'docker').includes(`container:${c.name}`)
			)
			.map((c) => c.id)
			.sort()
	]);
}
