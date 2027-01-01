// What a restore is about to replace, and what the backup before it has to hold: the thing itself and
// what it needs, whatever the plan of the backups includes. And whether it is still as it was once
// that backup is taken.
import { inArray } from 'drizzle-orm';
import { appDatabases } from '#lib/server/apps/deploy-db.js';
import { getApp, listApps } from '#lib/server/apps/apps.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { disksInside, mountTable } from '#lib/server/backup/backup-gaps.js';
import type { BackupScope } from '#lib/server/backup/backup-purpose.js';
import { exists } from '#lib/server/backup/restore-context.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import type { Db } from '#lib/server/db/index.js';
import { site, stack } from '#lib/server/db/schema.js';
import { snapshotPart } from '#lib/server/backup/restore-panel.js';
import { serverPartsNow } from '#lib/server/backup/server-copy.js';
import { rowHashes, type Hashes } from '#lib/server/backup/undo-merge.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { STACKS_DIR } from '#lib/server/docker/stacks.js';
import { currentSiteRelease, siteDir } from '#lib/server/sites/site-deploy.js';
import { itemKey } from '#lib/backups.js';
import { realPathsBy } from '#lib/server/host/files.js';
import { PANEL_PARTS, SERVER_PARTS, type RestoreKind } from '#lib/restore.js';
import { APPS_DIR } from '#lib/shared/paths.js';

export type Replaced = { kind: RestoreKind; id: string };

const ids = (items: readonly Replaced[], kind: RestoreKind): string[] =>
	items.filter((i) => i.kind === kind).map((i) => i.id);
const stackName = (id: string): string | undefined => /^stack:(.+)$/.exec(id)?.[1];

/**
 * The databases a restore of these concerns, as far as they are here: the chosen ones, and those an
 * app of them writes to, as it goes back to what it was only together with its data. The backup before
 * the restore holds them, and nobody else changes them until it has ended.
 */
export function concernedDatabases(items: readonly Replaced[], db: Db): string[] {
	const apps = listApps(db).filter((x) => ids(items, 'app').includes(x.id));
	const wanted = new Set([
		...ids(items, 'database'),
		...apps.flatMap((x) => appDatabases(x, db).map((d) => d.id))
	]);
	return listDatabases(db).flatMap((d) => (wanted.has(d.id) ? [d.id] : []));
}

/** The folders a restore of these puts others in the place of. */
export const foldersOf = (items: readonly Replaced[]): string[] => [
	...ids(items, 'site').map(siteDir),
	...ids(items, 'app').map((id) => `${APPS_DIR}/${id}`),
	...ids(items, 'docker')
		.flatMap((id) => stackName(id) ?? [])
		.map((name) => `${STACKS_DIR()}/${name}`),
	...ids(items, 'folder')
];

/** The backup before a restore of `items`; what is not on this server yet is left out. */
export async function scopeOf(
	items: readonly Replaced[],
	{ db, a }: { db: Db; a: AgentLike }
): Promise<BackupScope> {
	const wanted = new Set(concernedDatabases(items, db));
	const there: string[] = [];
	for (const folder of foldersOf(items)) if (await exists(a, folder)) there.push(folder);
	const [only] = items;
	// a mounted disk is known by where it really is
	const real = there.length > 0 ? await realPathsBy(a)(there) : [];
	return {
		name: items.length === 1 ? itemKey(only) : 'restore:all',
		// a disk in one of them is replaced with it, whether the plan knows of it or not
		folders: [...new Set([...there, ...disksInside([...there, ...real], await mountTable())])],
		databases: listDatabases(db).filter((d) => wanted.has(d.id)),
		docker: new Set(ids(items, 'docker')),
		// the panel's own records are in every backup; the server's settings are read only for these
		settings: items.some((i) => i.kind === 'server') ? 'needed' : false
	};
}

/** What the panel writes into these records by itself, whoever changes them or not. */
const BY_ITSELF = [
	...['state', 'failures', 'since', 'measuredAt', 'delayMs', 'collectedUntil', 'checkedAt'],
	...['lastAt', 'lastStatus', 'lastMs', 'lastError', 'lastOkAt', 'triedAt', 'error'],
	...['lastHandshakeAt', 'rxTotal', 'txTotal', 'rxSeen', 'txSeen']
];
/** Every record and setting a part of the panel's own replaces, as hashes: secrets are among them. */
const panelState = (items: readonly Replaced[], db: Db): [string, Hashes[]][] =>
	PANEL_PARTS.filter((p) => ids(items, 'panel').includes(p)).map((part) => {
		const { tables, settings } = snapshotPart(part, db);
		const rows = tables.flatMap((t) => t.rows.map((r) => rowHashes(r, BY_ITSELF)));
		return [part, [...rows, ...settings.map((s) => rowHashes(s))]];
	});

/**
 * What a change leaves behind on these: a deploy, saved settings, containers made anew, records of
 * the panel, the configuration of the server. The backup takes a while, and only what it holds may
 * be replaced after it. Files are not looked at: their folders are held (`foldersOf`).
 */
export async function stateOf(
	items: readonly Replaced[],
	{ db, a }: { db: Db; a: AgentLike }
): Promise<string> {
	const stacks = ids(items, 'docker').flatMap((id) => stackName(id) ?? []);
	const containers = ids(items, 'docker').length > 0 ? await listContainers(true) : [];
	const sites = db
		.select()
		.from(site)
		.where(inArray(site.id, ids(items, 'site')))
		.all();
	return JSON.stringify([
		// where a container answers is found out by the panel itself
		sites.map((r) => rowHashes(r, r.kind === 'container' ? ['upstream', 'updatedAt'] : [])),
		ids(items, 'site').map((id) => currentSiteRelease(id, db)),
		ids(items, 'app').map((id) => {
			const row = getApp(id, db);
			return [id, row ? rowHashes(row, ['healthCode', 'processExpected']) : null];
		}),
		db
			.select()
			.from(stack)
			.where(inArray(stack.name, stacks))
			.all()
			.map((r) => rowHashes(r)),
		panelState(items, db),
		await serverPartsNow(
			SERVER_PARTS.filter((p) => ids(items, 'server').includes(p)),
			a
		),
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
