// Sites and apps out of an opened backup: folder, record and what is linked to them.
import { ownsProcess } from '#lib/server/apps/app-names.js';
import { inAppTurn } from '#lib/server/apps/app-turn.js';
import type { Undo } from '#lib/server/backup/undo.js';
import { and, desc, eq } from 'drizzle-orm';
import { installRuntime, listRuntimes } from '#lib/server/apps/app-runtime.js';
import {
	allocatePort,
	appSource,
	destroyApp,
	getApp,
	listApps,
	provisionApp,
	removeProcesses,
	type AppRow,
	releaseRoot
} from '#lib/server/apps/apps.js';
import { liveCommit, setReleaseCommit } from '#lib/server/apps/deploy-records.js';
import { havePhp } from '#lib/server/apps/release-settings.js';
import { setAsidePorts } from '#lib/server/host/host-ports.js';
import type { Archive } from '#lib/server/backup/archive.js';
import { SET_ASIDE } from '#lib/server/backup/backup-selection.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { followContainers } from '#lib/server/sites/container-sites.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, deploy, deployHook, site } from '#lib/server/db/schema.js';
import { getHook, getHookFor } from '#lib/server/apps/deploy-hooks.js';
import { getGitAccount } from '#lib/server/git/git-accounts.js';
import { follow } from '#lib/server/platform/jobs.js';
import { bringFolder, exists, type RestoreContext } from '#lib/server/backup/restore-context.js';
import {
	currentSiteRelease,
	provisionSite,
	siteDir,
	siteSource
} from '#lib/server/sites/site-deploy.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { getSite } from '#lib/server/sites/sites.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import * as m from '#lib/paraglide/messages.js';
import { rowHashes } from '#lib/server/backup/undo-merge.js';

type Target = 'app' | 'site';
/**
 * The release records of an app or site become the backup's. The present ones are not deleted but
 * set aside under a name of their own (`deploysBack` brings them back), so the journal holds a name
 * and not every record with its log; they go when the restore succeeded.
 */
async function replaceDeploys(
	ctx: RestoreContext,
	kind: Target,
	id: string,
	rows: (typeof deploy.$inferSelect)[]
): Promise<void> {
	const { db, undo } = ctx;
	const aside = `${id}${SET_ASIDE}${ctx.stamp}`;
	db.transaction((tx) => {
		tx.update(deploy)
			.set({ targetId: aside })
			.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, id)))
			.run();
		// new numbers: the old ones may be taken by now
		for (const row of rows)
			tx.insert(deploy)
				.values({ ...row, id: undefined })
				.run();
		undo.write('releases', { op: 'deploys', kind, id, aside });
	});
	await undo.saved();
	ctx.finish.push(() =>
		Promise.resolve(
			void db
				.delete(deploy)
				.where(and(eq(deploy.targetKind, kind), eq(deploy.targetId, aside)))
				.run()
		)
	);
}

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
const liveDeploy = (kind: Target, id: string, releaseDir: string | null, db: Db) =>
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

/**
 * Columns the restore's own later steps write (a deploy, a container made again): they say what the
 * restore put in place, so taking it back always puts the old value back.
 */
const FOLLOW_THE_RESTORE = {
	app: ['currentRelease', 'healthCode', 'updatedAt'],
	site: ['upstream', 'updatedAt'],
	database: ['image', 'volume', 'status', 'updatedAt']
} as const;

/**
 * Writes a record whether it exists or not, without breaking the links that point at it. The step
 * that takes it back is written down first: a panel that ends between the two leaves no change the
 * journal does not know.
 */
export async function putRow<T extends { id: string }>(
	undo: Undo,
	label: string,
	write: {
		table: 'site' | 'app' | 'database';
		insert: (row: T) => void;
		update: (row: T) => void;
		remove: (id: string) => void;
	},
	current: T | undefined,
	next: T
): Promise<void> {
	await undo.add(label, {
		op: 'row',
		table: write.table,
		id: next.id,
		before: current ?? null,
		wrote: rowHashes(next, FOLLOW_THE_RESTORE[write.table])
	});
	if (current) write.update(next);
	else write.insert(next);
}
/**
 * The automatic deploy of an app or a site comes back with it: the same address and secret, so a
 * webhook still set in the repository works on. The one the panel had added went when the item was
 * deleted, so it is no longer known as the panel's. Only for an item that was deleted: one that is
 * there and has no address had it turned off, and an older backup must not let its secret in again.
 */
async function putHook(ctx: RestoreContext, kind: Target, id: string): Promise<void> {
	const { archive, db, undo, emit } = ctx;
	const saved = getHookFor(kind, id, archive.db);
	if (!saved || getHook(saved.id, db)) return;
	db.transaction((tx) => {
		tx.insert(deployHook)
			.values({ ...saved, secretEnc: archive.secret(saved.secretEnc), githubHookId: null })
			.run();
		undo.write('record', { op: 'delete', table: 'deployHook', key: saved.id });
	});
	await undo.saved();
	emit(`-- ${m.restore_note_push_deploy()}`);
}
const siteTable = (db: Db) => ({
	table: 'site' as const,
	insert: (row: SiteRow) => void db.insert(site).values(row).run(),
	update: (row: SiteRow) => void db.update(site).set(row).where(eq(site.id, row.id)).run(),
	remove: (id: string) => void db.delete(site).where(eq(site.id, id)).run()
});
const appTable = (db: Db) => ({
	table: 'app' as const,
	insert: (row: AppRow) => void db.insert(app).values(row).run(),
	update: (row: AppRow) => void db.update(app).set(row).where(eq(app.id, row.id)).run(),
	remove: (id: string) => void db.delete(app).where(eq(app.id, id)).run()
});

/** Why the files of the live release cannot be had; null when they are there or can be fetched. */
async function filesMissing(
	archive: Pick<Archive, 'root'>,
	releaseDir: string | null,
	isGit: boolean,
	a: AgentLike
): Promise<string | null> {
	if (releaseDir === null || isGit) return null;
	return (await exists(a, `${archive.root}${releaseDir}`)) ? null : m.restore_error_no_release();
}

/** Why a site of the backup cannot be restored right now. */
export async function siteBlocked(
	archive: Archive,
	row: SiteRow,
	a: AgentLike,
	db: Db = getDb()
): Promise<string | null> {
	const taken = domainConflicts(parseDomains(row), listSites(db), row.id, panelSite(), db);
	if (taken.length) return m.restore_error_domain({ domains: taken.join(', ') });
	if (row.kind === 'app' && (!row.appId || !getApp(row.appId, db)))
		return m.restore_error_app_first();
	if (row.kind !== 'static') return null;
	const git = siteSource(row)?.kind === 'git';
	return filesMissing(archive, currentSiteRelease(row.id, archive.db), git, a);
}

const siteFromArchive = (archive: Archive, row: SiteRow): SiteRow => ({
	...row,
	// the address of a container is looked up again
	upstream: row.kind === 'container' ? null : row.upstream,
	deployKeyEnc: row.deployKeyEnc && archive.secret(row.deployKeyEnc)
});

export async function restoreSite(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, a, undo, emit } = ctx;
	const saved = getSite(id, archive.db);
	if (!saved) throw new Error(m.restore_error_gone());
	const blocked = await siteBlocked(archive, saved, a, db);
	if (blocked) throw new Error(blocked);
	const row = siteFromArchive(archive, saved);
	const isStatic = row.kind === 'static';
	const release = isStatic ? currentSiteRelease(id, archive.db) : null;
	const hasRelease = release !== null && (await exists(a, `${archive.root}${release}`));

	// taken back last, when files and records are the old ones again
	await undo.add('web server', { op: 'caddy' }, () => applyCaddy(db));
	if (isStatic) {
		const folder = await bringFolder(ctx, siteDir(id));
		await folder.put();
		await provisionSite(row, a);
	}
	emit('-- record');
	const current = getSite(id, db);
	await putRow(undo, 'record', siteTable(db), current, row);
	if (!current) await putHook(ctx, 'site', id);
	await replaceDeploys(
		ctx,
		'site',
		id,
		hasRelease ? liveDeploy('site', id, release, archive.db) : []
	);
	if (release !== null && !hasRelease) {
		emit(`-- ${m.restore_note_fetch()}`);
		const r = await ctx.runners.site(row, { kind: 'git', actor: ctx.actor }, emit);
		if (r.status !== 'ok') throw new Error(r.error ?? r.status);
	}
	await applyCaddy(db);
	if (row.kind === 'container') await followContainers();
}

/**
 * Sites that led to an app or a container when the backup was made: one that lost its link gets it
 * back, one that is gone returns. A site that leads somewhere else by now is left alone.
 */
export async function restoreLinkedSites(
	ctx: RestoreContext,
	linked: (row: SiteRow) => boolean
): Promise<void> {
	const { archive, db, undo, emit } = ctx;
	const rows = listSites(archive.db).filter(linked);
	if (rows.length === 0) return;
	await undo.add('web server', { op: 'caddy' }, () => applyCaddy(db));
	for (const saved of rows) {
		const current = getSite(saved.id, db);
		if (current) {
			if (current.kind === 'app' && saved.kind === 'app' && current.appId === null)
				await putRow(undo, `link of ${saved.name}`, siteTable(db), current, {
					...current,
					appId: saved.appId
				});
			continue;
		}
		const taken = domainConflicts(parseDomains(saved), listSites(db), saved.id, panelSite(), db);
		if (taken.length) {
			emit(`-- ${m.restore_note_site_skipped({ name: saved.name, domains: taken.join(', ') })}`);
			continue;
		}
		emit(`-- ${m.restore_note_site({ name: saved.name })}`);
		await putRow(
			undo,
			`site ${saved.name}`,
			siteTable(db),
			undefined,
			siteFromArchive(archive, saved)
		);
	}
	await applyCaddy(db);
	await followContainers();
}

/** Why an app of the backup cannot be restored right now. */
export async function appBlocked(
	archive: Archive,
	row: AppRow,
	a: AgentLike,
	db: Db = getDb()
): Promise<string | null> {
	const source = appSource(row);
	const missing = await filesMissing(archive, row.currentRelease, source.kind === 'git', a);
	if (missing) return missing;
	const needsAccount =
		source.kind === 'git' && source.accountId !== undefined && source.repo !== undefined;
	return needsAccount && !getGitAccount(source.accountId!, db)
		? m.restore_error_account_first({ id: source.accountId! })
		: null;
}

export async function restoreApp(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, a, emit } = ctx;
	const saved = getApp(id, archive.db);
	if (!saved) throw new Error(m.restore_error_gone());
	const blocked = await appBlocked(archive, saved, a, db);
	if (blocked) throw new Error(blocked);
	const current = getApp(id, db);
	const others = listApps(db).filter((r) => r.id !== id);
	const taken = [
		...others.map((r) => r.port),
		// the stand-in of another app's deploy may have it for the moment
		...setAsidePorts().flatMap((p) => (p.id === id ? [] : [p.port]))
	];
	const busy = taken.includes(saved.port);
	const port = busy ? allocatePort(taken) : saved.port;
	if (busy) emit(`-- ${m.restore_note_port({ old: saved.port, port })}`);
	const release = saved.currentRelease;
	const hasRelease = release !== null && (await exists(a, `${archive.root}${release}`));
	const row: AppRow = {
		...saved,
		port,
		envEnc: archive.secret(saved.envEnc),
		deployKeyEnc: saved.deployKeyEnc && archive.secret(saved.deployKeyEnc),
		// set again by the deploy below
		currentRelease: null
	};
	if (row.nodeVersion && !(await listRuntimes()).some((r) => r.version === row.nodeVersion)) {
		emit(`-- Node ${row.nodeVersion}`);
		await follow(installRuntime(row.nodeVersion), emit);
	}
	await havePhp(row, { agent: a }, emit);

	const folder = await bringFolder(ctx, row.dir);
	// from here on the processes change: no stop, start or deploy of somebody else in between
	await inAppTurn(id, () => putApp(ctx, { saved, current, row, hasRelease, folder }));
	await restoreLinkedSites(ctx, (s) => s.kind === 'app' && s.appId === id);
}

async function putApp(
	ctx: RestoreContext,
	o: {
		saved: AppRow;
		current: AppRow | undefined;
		row: AppRow;
		hasRelease: boolean;
		folder: Awaited<ReturnType<typeof bringFolder>>;
	}
): Promise<void> {
	const { archive, db, a, undo, emit, actor } = ctx;
	const { saved, current, row, hasRelease, folder } = o;
	const { id } = row;
	const release = saved.currentRelease;
	// the app starts again on the release it ran, also when the panel ends first (the start runs
	// the same rollback from the journal)
	if (current?.currentRelease) {
		const releaseDir = current.currentRelease;
		// one that was stopped by hand stays stopped when the restore is taken back
		const stopped = await a.call('pm2.list', {}, { timeoutMs: 15_000 }).then(
			(r) => {
				const own = r.processes.filter((p) => ownsProcess(id, p.name));
				return own.length > 0 && own.every((p) => p.status === 'stopped');
			},
			() => false
		);
		// taken back by the runner the start of the panel uses too: an app that does not come up is
		// told about, and holds nothing back
		await undo.add('start again', {
			op: 'app-start',
			app: id,
			release: releaseDir,
			...(stopped ? { stopped } : {})
		});
	}
	emit('-- stop');
	await removeProcesses(id, a);
	await folder.put();
	// written before the deploy below starts any: the processes it starts go, from the journal too
	// (the files of a new app go with the folder's own step)
	await undo.add('processes', { op: 'pm2-remove', app: id }, () =>
		current ? inAppTurn(id, () => removeProcesses(id, a)) : destroyApp(row, db, a)
	);
	await putRow(undo, 'record', appTable(db), current, row);
	if (!current) await putHook(ctx, 'app', id);
	const live = hasRelease ? liveDeploy('app', id, release, archive.db) : [];
	await replaceDeploys(ctx, 'app', id, live);
	await provisionApp(row, a);
	if (release !== null) {
		const commit = live[0]?.commit ?? liveCommit(id, 'app', archive.db);
		if (!hasRelease) emit(`-- ${m.restore_note_fetch()}`);
		const r = await ctx.runners.app(
			row,
			hasRelease
				? {
						kind: 'restore',
						actor,
						releaseDir: release,
						rootDir: releaseRoot(saved, release, archive.db)
					}
				: { kind: 'git', actor },
			emit
		);
		if (r.status !== 'ok') throw new Error(r.error ?? r.status);
		if (hasRelease && commit) setReleaseCommit(release, commit, db);
	}
}
