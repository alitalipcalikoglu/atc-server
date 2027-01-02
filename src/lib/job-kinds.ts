// Every kind of background job, in one place: what it is called, which part of the panel it changes
// and whether it waits in line with the other heavy ones. `startJob` takes no kind that is not here.
// (Before: three tables written apart. A site's deploy refreshed the pages of the apps, and a job of
// the mail server was shown as `mail.server`.)
import type { AuditArea } from '#lib/audit.js';
import { parentPath } from '#lib/files.js';
import * as m from '#lib/paraglide/messages.js';

/** The page with what a job made: a path of the panel, and the words of the button that leads there. */
export type JobNext = { label: string; path: string };
type Result = Record<string, unknown>;

type JobInfo = {
	/** `rest`: what follows the kind (`docker.pull:nginx`). */
	label: (rest: string) => string;
	/** The pages that show what it changed follow its end. */
	area: Exclude<AuditArea, 'account' | 'other'>;
	/** Takes much memory, processor or disk: two at a time. */
	heavy?: true;
	/** Where its work is looked at once it went well; none when that is the page it starts from. */
	next?: (rest: string, result: Result) => JobNext | null;
};

const textOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const at = (label: string, base: string, id: string | null, more = ''): JobNext | null =>
	id ? { label, path: `${base}/${encodeURIComponent(id)}${more}` } : null;
const toApp = (id: string | null) => at(m.job_next_app(), '/apps', id);
const toSite = (id: string | null) => at(m.job_next_site(), '/sites', id);
const toDatabase = (id: string | null) => at(m.job_next_database(), '/databases', id);
const toDumps = (id: string | null) => at(m.backup_pull_open(), '/databases', id, '?tab=dumps');
const toContainer = (_: string, r: Result) => at(m.job_next_container(), '/docker', textOf(r.id));
const toFolder = (path: string | null): JobNext | null =>
	path ? { label: m.job_next_folder(), path: `/files?path=${encodeURIComponent(path)}` } : null;
/** The folder a file of the result lies in. */
const toFolderOf = (path: string | null) => toFolder(path && parentPath(path));
/** The snapshots, of the one repository the backup went to. */
const toSnapshots = (_: string, r: Result): JobNext => {
	const ids: unknown[] = Array.isArray(r.repoIds) ? r.repoIds : [];
	const one = ids.length === 1 ? textOf(ids[0]) : null;
	const path = `/backups?tab=snapshots${one ? `&repo=${encodeURIComponent(one)}` : ''}`;
	return { label: m.backup_pull_open(), path };
};
/** What came back out of a backup; a whole backup has no single page. */
const toRestored = (_: string, r: Result): JobNext | null => {
	const id = textOf(r.id);
	if (r.kind === 'app') return toApp(id);
	if (r.kind === 'site') return toSite(id);
	if (r.kind === 'database') return toDatabase(id);
	if (r.kind === 'folder') return toFolder(id);
	if (r.kind !== 'docker') return null;
	return id?.startsWith('stack:')
		? { label: m.store_open_stack(), path: '/docker?tab=stacks' }
		: { label: m.job_next_containers(), path: '/docker?tab=containers' };
};

export const JOB_KINDS = {
	'panel.update': { label: () => m.jobkind_panel_update(), area: 'settings' },
	'panel.update.wait': { label: () => m.jobkind_panel_update_wait(), area: 'settings' },
	'panel.pm2': { label: () => m.jobkind_panel_pm2(), area: 'settings' },
	'deps.check': { label: () => m.jobkind_deps_check(), area: 'settings' },
	'apt.upgrade': { label: () => m.jobkind_apt_upgrade(), area: 'services', heavy: true },
	'files.copy': {
		label: () => m.jobkind_files_copy(),
		area: 'files',
		heavy: true,
		next: (_, r) => toFolderOf(textOf(r.to))
	},
	'files.move': {
		label: () => m.jobkind_files_move(),
		area: 'files',
		heavy: true,
		next: (_, r) => toFolderOf(textOf(r.to))
	},
	'files.delete': { label: () => m.jobkind_files_delete(), area: 'files' },
	'files.perms': { label: () => m.jobkind_files_perms(), area: 'files' },
	'files.extract': {
		label: () => m.jobkind_files_extract(),
		area: 'files',
		heavy: true,
		next: (_, r) => toFolder(textOf(r.to))
	},
	'files.compress': {
		label: () => m.jobkind_files_compress(),
		area: 'files',
		heavy: true,
		next: (_, r) => toFolderOf(textOf(r.to))
	},
	'docker.install': { label: () => m.jobkind_docker_install(), area: 'docker' },
	'docker.pull': {
		label: (image) => m.jobkind_docker_pull({ image }),
		area: 'docker',
		heavy: true
	},
	'docker.create': {
		label: (name) => m.jobkind_docker_create({ name }),
		area: 'docker',
		heavy: true,
		next: toContainer
	},
	'docker.recreate': {
		label: (name) => m.jobkind_docker_recreate({ name }),
		area: 'docker',
		heavy: true,
		next: toContainer
	},
	'docker.stack': {
		label: (name) => m.jobkind_docker_stack({ name }),
		area: 'docker',
		heavy: true
	},
	'store.install': {
		label: (name) => m.jobkind_store_install({ name }),
		area: 'store',
		heavy: true
	},
	'store.update': {
		label: (name) => m.jobkind_store_update({ name }),
		area: 'store',
		heavy: true
	},
	'fail2ban.install': { label: () => m.jobkind_fail2ban_install(), area: 'security' },
	'quota.enable': { label: () => m.jobkind_quota_enable(), area: 'apps' },
	'runtime.install': { label: () => m.jobkind_runtime_install(), area: 'apps', heavy: true },
	'php.install': { label: () => m.jobkind_php_install(), area: 'apps', heavy: true },
	'php.remove': { label: () => m.jobkind_php_remove(), area: 'apps' },
	'app.wordpress': {
		label: (name) => m.jobkind_app_wordpress({ name }),
		area: 'apps',
		next: toApp
	},
	'app.delete': { label: (name) => m.jobkind_app_delete({ name }), area: 'apps' },
	'app.script': { label: () => m.jobkind_app_script(), area: 'apps', heavy: true, next: toApp },
	'deploy:app': { label: () => m.jobkind_deploy_app(), area: 'apps', heavy: true, next: toApp },
	'deploy:site': { label: () => m.jobkind_deploy_site(), area: 'sites', heavy: true, next: toSite },
	'deploy:stack': {
		label: () => m.jobkind_deploy_app(),
		area: 'docker',
		heavy: true,
		next: (name) => at(m.job_next_app(), '/docker/apps', name)
	},
	'site.delete': { label: (name) => m.jobkind_site_delete({ name }), area: 'sites' },
	'caddy.cert': { label: (domain) => m.jobkind_caddy_cert({ domain }), area: 'sites' },
	'caddy.filter': { label: () => m.jobkind_caddy_filter(), area: 'sites' },
	'dns.cert': { label: () => m.jobkind_dns_cert(), area: 'sites' },
	'db.provision': { label: () => m.jobkind_db_provision(), area: 'databases', next: toDatabase },
	'db.dump': { label: () => m.jobkind_db_dump(), area: 'databases', heavy: true, next: toDumps },
	'db.base': { label: () => m.jobkind_db_base(), area: 'databases', heavy: true, next: toDumps },
	'db.restore': {
		label: () => m.jobkind_db_restore(),
		area: 'databases',
		heavy: true,
		next: toDatabase
	},
	'db.copy': { label: () => m.jobkind_db_restore(), area: 'databases', next: toDatabase },
	'db.standby': {
		label: () => m.jobkind_db_standby(),
		area: 'databases',
		next: (_, r) => toDatabase(textOf(r.id))
	},
	'db.update': {
		label: () => m.jobkind_db_update(),
		area: 'databases',
		heavy: true,
		next: toDatabase
	},
	'db.password': { label: () => m.jobkind_db_password(), area: 'databases', next: toDatabase },
	'restic.install': { label: () => m.jobkind_restic_install(), area: 'backups' },
	'backup.run': {
		label: () => m.jobkind_backup_run(),
		area: 'backups',
		heavy: true,
		next: toSnapshots
	},
	'backup.check': { label: () => m.jobkind_backup_check(), area: 'backups', heavy: true },
	'backup.restore': {
		label: () => m.jobkind_backup_restore(),
		area: 'backups',
		heavy: true,
		next: (_, r) =>
			at(
				m.job_next_backup(),
				'/backups/restores',
				typeof r.runId === 'number' ? String(r.runId) : null
			)
	},
	'backup.restore-item': {
		label: () => m.jobkind_backup_restore_item(),
		area: 'backups',
		heavy: true,
		next: toRestored
	},
	'backup.pull-dump': {
		label: () => m.jobkind_backup_pull_dump(),
		area: 'backups',
		heavy: true,
		next: (_, r) => toDumps(textOf(r.databaseId))
	},
	'backup.forget': { label: () => m.jobkind_backup_forget(), area: 'backups', heavy: true },
	'backup.wipe': { label: () => m.jobkind_backup_wipe(), area: 'backups', heavy: true },
	'backup.repair': { label: () => m.jobkind_backup_repair(), area: 'backups', heavy: true },
	'depot.change': { label: () => m.jobkind_depot(), area: 'backups' },
	'mail.server': { label: () => m.jobkind_mail_server(), area: 'mail' },
	'mail.test': { label: () => m.jobkind_mail_test(), area: 'mail' },
	'rclone.install': { label: () => m.jobkind_rclone_install(), area: 'server' },
	'remotedisk.apply': { label: (name) => m.jobkind_remotedisk({ name }), area: 'server' },
	'system.swap': { label: () => m.jobkind_system_swap(), area: 'server' },
	'system.locale': { label: () => m.jobkind_system_locale(), area: 'server' },
	'vpn.apply': { label: () => m.jobkind_vpn_apply(), area: 'server' },
	'vpn.install': { label: () => m.jobkind_vpn_install(), area: 'server' },
	'servers.update': { label: () => m.jobkind_servers_update(), area: 'servers' },
	'servers.install': { label: (host) => m.jobkind_server_install({ host }), area: 'servers' }
} as const satisfies Record<string, JobInfo>;

export type JobHead = keyof typeof JOB_KINDS;
/** A kind as a job carries it: alone, or with what it works on behind a colon. */
export type JobKind = JobHead | `${JobHead}:${string}`;

/** Where to look at what a job that went well made; `result` as the job left it. */
export function jobNext(kind: string, result: unknown): JobNext | null {
	const known = jobInfo(kind);
	const r = typeof result === 'object' && result !== null ? (result as Result) : {};
	return known?.info.next?.(known.rest, r) ?? null;
}

/**
 * True when `target` is the page at `shown`: whatever else that address asks for (a sort order, a filter)
 * makes it no other page.
 */
export function showsPage(shown: string, target: string): boolean {
	const now = new URL(shown);
	const to = new URL(target, now);
	return (
		to.pathname === now.pathname &&
		[...to.searchParams].every(([k, v]) => now.searchParams.get(k) === v)
	);
}

/**
 * The entry of a kind and what follows it; null for one this release does not know (a job of a
 * newer release after going back).
 */
export function jobInfo(kind: string): { info: JobInfo; rest: string } | null {
	const parts = kind.split(':');
	for (const words of [2, 1]) {
		const head = parts.slice(0, words).join(':');
		if (Object.hasOwn(JOB_KINDS, head))
			return { info: JOB_KINDS[head as JobHead], rest: parts.slice(words).join(':') };
	}
	return null;
}
