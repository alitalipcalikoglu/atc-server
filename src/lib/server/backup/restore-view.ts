// The contents page of an opened backup: what is in it, whether it is on the server now and what
// stands in the way of putting it back.
import { ListTooLong, releaseList, useList } from '#lib/server/backup/snapshot-list.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import { withArchive } from '#lib/server/backup/archive.js';
import { listApps } from '#lib/server/apps/apps.js';
import { getRun } from '#lib/server/backup/backup-runs.js';
import type { BackupRunRow } from '#lib/server/backup/backup-types.js';
import { getRepo, type BackupRepo } from '#lib/server/backup/backup-repos.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { getDb } from '#lib/server/db/index.js';
import { snapshotsCache } from '#lib/server/backup/backup-view.js';
import { IMAGE_TAG } from '#lib/backups.js';
import { imageApp } from '#lib/server/db/schema.js';
import { type DockerSource, sourceTag } from '#lib/server/backup/backup-docker.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import { defaultAgent, exists } from '#lib/server/backup/restore-context.js';
import { archivedDocker, dockerBlocked } from '#lib/server/backup/restore-docker-check.js';
import { databaseBlocked } from '#lib/server/backup/restore-database.js';
import { folderBlocked, savedFolders } from '#lib/server/backup/restore-folder.js';
import { appBlocked, siteBlocked } from '#lib/server/backup/restore-files.js';
import { usableParts } from '#lib/server/backup/restore-item.js';
import { partsOfBackup, sameBackup } from '#lib/server/backup/backup-parts.js';
import { panelPartSize } from '#lib/server/backup/restore-panel.js';
import { archiveRoot } from '#lib/server/backup/archive.js';
import { engineTitle } from '#lib/databases.js';
import { serverCopyOf } from '#lib/server/backup/server-copy.js';
import {
	PANEL_PARTS,
	SERVER_PARTS,
	type ArchiveView,
	type PanelPart,
	type RestoreItem,
	type ServerPart
} from '#lib/restore.js';
import * as m from '#lib/paraglide/messages.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';

const partNames: Record<PanelPart, () => string> = {
	settings: m.restore_part_settings,
	git: m.restore_part_git,
	registries: m.restore_part_registries,
	notifications: m.restore_part_notifications,
	uptime: m.restore_part_uptime,
	tasks: m.restore_part_tasks,
	vpn: m.restore_part_vpn,
	dns: m.restore_part_dns,
	mail: m.restore_part_mail,
	templates: m.restore_part_templates
};
const partDetails: Record<PanelPart, () => string> = {
	settings: m.restore_part_settings_desc,
	git: m.restore_part_git_desc,
	registries: m.restore_part_registries_desc,
	notifications: m.restore_part_notifications_desc,
	uptime: m.restore_part_uptime_desc,
	tasks: m.restore_part_tasks_desc,
	vpn: m.restore_part_vpn_desc,
	dns: m.restore_part_dns_desc,
	mail: m.restore_part_mail_desc,
	templates: m.restore_part_templates_desc
};

const serverNames: Record<ServerPart, () => string> = {
	firewall: m.restore_server_firewall,
	ssh: m.restore_server_ssh,
	fail2ban: m.restore_server_fail2ban,
	users: m.restore_server_users,
	system: m.restore_server_system
};
const serverDetails: Record<ServerPart, () => string> = {
	firewall: m.restore_server_firewall_desc,
	ssh: m.restore_server_ssh_desc,
	fail2ban: m.restore_server_fail2ban_desc,
	users: m.restore_server_users_desc,
	system: m.restore_server_system_desc
};

/** An opened backup whose folder is still there. */
export function openedBackup(id: number): BackupRunRow | null {
	const run = getRun(id);
	return run?.kind === 'restore' && run.status === 'ok' ? run : null;
}

/** The snapshots of the opened backup; the whole list counts as used until they are found. */
async function partsIn(
	repo: BackupRepo,
	run: BackupRunRow
): Promise<{ snapshots: ResticSnapshot[]; takenAt: string | null; error: string | null }> {
	let error: string | null = null;
	const find = async (all: ResticSnapshot[]) => {
		const takenAt = all.find((s) => s.id === run.snapshotId)?.time ?? null;
		try {
			const parts = await partsOfBackup(all, run.snapshotId ?? '', {
				db: getDb(),
				restic: defaultAgent,
				a: defaultAgent,
				repo
			});
			const snapshots = usableParts(sameBackup(all, run.snapshotId ?? '', parts));
			return { error, takenAt, snapshots };
		} catch (e) {
			// Databases and Docker wait for the list. Sites, apps and the panel's records lie in the
			// file snapshot: the page showed nothing at all
			log.warn(
				{ repo: repo.id, err: errMessage(e) },
				'restore: the parts of a backup are not known'
			);
			return { error: error ?? errText(e), takenAt, snapshots: [] };
		}
	};
	let all: ResticSnapshot[] | null;
	let done: () => void;
	try {
		all = await snapshotsCache.get(repo.id);
		done = useList(all);
	} catch (e) {
		// too long for the page's list: the lean one, only for this look
		let why: unknown = e;
		all =
			e instanceof ListTooLong
				? await listSnapshots(repo, [], {}, undefined, true).catch((again: unknown) => {
						why = again;
						return null;
					})
				: null;
		// a list that did not come is not an empty repository: the page says why
		if (all === null) {
			error = errText(why);
			log.warn(
				{ repo: repo.id, err: errMessage(why) },
				'restore: the snapshots could not be listed'
			);
		}
		done = () => releaseList(all);
	}
	try {
		return await find(all ?? []);
	} finally {
		done();
	}
}

export async function loadArchive(run: BackupRunRow): Promise<ArchiveView> {
	const a = defaultAgent;
	const repo = run.repoId ? getRepo(run.repoId) : null;
	let dockerError: string | null = null;
	const [{ snapshots, takenAt, error: repoError }, containers] = await Promise.all([
		repo ? partsIn(repo, run) : { snapshots: [], takenAt: null, error: null },
		listContainers(true).catch((e: unknown) => {
			dockerError = errText(e);
			log.warn({ err: errMessage(e) }, 'restore: the containers could not be listed');
			return [];
		})
	]);
	const unread: ArchiveView['unread'] = repoError
		? { what: 'repo', reason: repoError }
		: dockerError
			? { what: 'docker', reason: dockerError }
			: null;
	// what hangs on the unread answer is held back for that reason, not for "no snapshot found"
	const held = unread
		? unread.what === 'repo'
			? m.restore_error_repo_unread({ reason: unread.reason })
			: m.restore_error_docker_unread({ reason: unread.reason })
		: null;
	return withArchive(run, async (archive) => {
		const now = {
			site: new Set(listSites().map((r) => r.id)),
			app: new Set(listApps().map((r) => r.id)),
			database: new Set(listDatabases().map((r) => r.id)),
			docker: new Set([
				...listStacks().map((r) => `stack:${r.name}`),
				...containers.map((c) => `container:${c.name}`)
			])
		};
		const items: RestoreItem[] = [];
		const savedApps = new Set(listApps(archive.db).map((r) => r.id));
		for (const r of listSites(archive.db)) {
			const blocked = await siteBlocked(archive, r, a);
			// a site of an app that is not here yet waits for that app of the same backup
			const waits = blocked === m.restore_error_app_first() && r.appId && !now.app.has(r.appId);
			items.push({
				kind: 'site',
				id: r.id,
				name: r.name,
				detail: parseDomains(r).join(', '),
				exists: now.site.has(r.id),
				blocked,
				...(waits && savedApps.has(r.appId!) ? { after: { kind: 'app', id: r.appId! } } : {})
			});
		}
		for (const r of listApps(archive.db))
			items.push({
				kind: 'app',
				id: r.id,
				name: r.name,
				detail: m.restore_app_detail({ port: r.port }),
				exists: now.app.has(r.id),
				blocked: await appBlocked(archive, r, a)
			});
		for (const r of listDatabases(archive.db))
			items.push({
				kind: 'database',
				id: r.id,
				name: r.name,
				detail: engineTitle(r.engine, r.image),
				exists: now.database.has(r.id),
				blocked: held ?? databaseBlocked(r, snapshots, containers)
			});
		const built = new Set(
			archive.db
				.select({ stack: imageApp.stack })
				.from(imageApp)
				.all()
				.map((r) => r.stack)
		);
		/** Of an app built here also whether its very image comes back, or one made again. */
		const stackDetail = (s: DockerSource, id: string): string => {
			const what =
				s.volumes.length > 0
					? m.restore_stack_detail({ volumes: s.volumes.length })
					: m.restore_stack_plain();
			// what the backup holds is not known while its parts are not
			if (!built.has(s.name) || held) return what;
			const saved = snapshots.some((x) => x.tags.includes(id) && x.tags.includes(IMAGE_TAG));
			return `${what}. ${saved ? m.restore_stack_image_saved() : m.restore_stack_image_built()}`;
		};
		const docker = archivedDocker(archive);
		for (const s of docker.sources) {
			const id = sourceTag(s);
			items.push({
				kind: 'docker',
				id,
				name: s.name,
				detail: s.kind === 'stack' ? stackDetail(s, id) : (s.spec?.image ?? ''),
				exists: now.docker.has(id),
				blocked: held ?? dockerBlocked(s, snapshots, containers)
			});
		}
		for (const path of savedFolders(archive)) {
			const files = `${archive.root}${path}`;
			items.push({
				kind: 'folder',
				id: path,
				name: path,
				detail: '',
				exists: await exists(a, path),
				blocked: await folderBlocked(archive, path, a),
				...((await exists(a, files)) ? { files } : {})
			});
		}
		for (const part of PANEL_PARTS)
			if (panelPartSize(part, archive.db) > 0)
				items.push({
					kind: 'panel',
					id: part,
					name: partNames[part](),
					detail: partDetails[part](),
					exists: true,
					blocked: null
				});
		const server = serverCopyOf(archive.db);
		for (const part of SERVER_PARTS)
			if (server?.[part])
				items.push({
					kind: 'server',
					id: part,
					name: serverNames[part](),
					detail: serverDetails[part](),
					exists: true,
					blocked: null
				});
		return {
			runId: run.id,
			takenAt,
			openedAt: run.startedAt,
			path: archiveRoot(run),
			items,
			unread,
			unreadable: docker.unreadable
		};
	});
}
