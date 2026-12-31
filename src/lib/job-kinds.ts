// Every kind of background job, in one place: what it is called, which part of the panel it changes
// and whether it waits in line with the other heavy ones. `startJob` takes no kind that is not here.
// (Before: three tables written apart. A site's deploy refreshed the pages of the apps, and a job of
// the mail server was shown as `mail.server`.)
import type { AuditArea } from '#lib/audit.js';
import * as m from '#lib/paraglide/messages.js';

type JobInfo = {
	/** `rest`: what follows the kind (`docker.pull:nginx`). */
	label: (rest: string) => string;
	/** The pages that show what it changed follow its end. */
	area: Exclude<AuditArea, 'account' | 'other'>;
	/** Takes much memory, processor or disk: two at a time. */
	heavy?: true;
};

export const JOB_KINDS = {
	'panel.update': { label: () => m.jobkind_panel_update(), area: 'settings' },
	'panel.update.wait': { label: () => m.jobkind_panel_update_wait(), area: 'settings' },
	'panel.pm2': { label: () => m.jobkind_panel_pm2(), area: 'settings' },
	'deps.check': { label: () => m.jobkind_deps_check(), area: 'settings' },
	'apt.upgrade': { label: () => m.jobkind_apt_upgrade(), area: 'services', heavy: true },
	'files.copy': { label: () => m.jobkind_files_copy(), area: 'files', heavy: true },
	'files.move': { label: () => m.jobkind_files_move(), area: 'files', heavy: true },
	'files.delete': { label: () => m.jobkind_files_delete(), area: 'files' },
	'files.perms': { label: () => m.jobkind_files_perms(), area: 'files' },
	'files.extract': { label: () => m.jobkind_files_extract(), area: 'files', heavy: true },
	'files.compress': { label: () => m.jobkind_files_compress(), area: 'files', heavy: true },
	'docker.install': { label: () => m.jobkind_docker_install(), area: 'docker' },
	'docker.pull': {
		label: (image) => m.jobkind_docker_pull({ image }),
		area: 'docker',
		heavy: true
	},
	'docker.create': {
		label: (name) => m.jobkind_docker_create({ name }),
		area: 'docker',
		heavy: true
	},
	'docker.recreate': {
		label: (name) => m.jobkind_docker_recreate({ name }),
		area: 'docker',
		heavy: true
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
	'app.wordpress': { label: (name) => m.jobkind_app_wordpress({ name }), area: 'apps' },
	'app.delete': { label: (name) => m.jobkind_app_delete({ name }), area: 'apps' },
	'app.script': { label: () => m.jobkind_app_script(), area: 'apps', heavy: true },
	'deploy:app': { label: () => m.jobkind_deploy_app(), area: 'apps', heavy: true },
	'deploy:site': { label: () => m.jobkind_deploy_site(), area: 'sites', heavy: true },
	'deploy:stack': { label: () => m.jobkind_deploy_app(), area: 'docker', heavy: true },
	'site.delete': { label: (name) => m.jobkind_site_delete({ name }), area: 'sites' },
	'caddy.cert': { label: (domain) => m.jobkind_caddy_cert({ domain }), area: 'sites' },
	'caddy.filter': { label: () => m.jobkind_caddy_filter(), area: 'sites' },
	'dns.cert': { label: () => m.jobkind_dns_cert(), area: 'sites' },
	'db.provision': { label: () => m.jobkind_db_provision(), area: 'databases' },
	'db.dump': { label: () => m.jobkind_db_dump(), area: 'databases', heavy: true },
	'db.restore': { label: () => m.jobkind_db_restore(), area: 'databases', heavy: true },
	'db.copy': { label: () => m.jobkind_db_restore(), area: 'databases' },
	'db.update': { label: () => m.jobkind_db_update(), area: 'databases', heavy: true },
	'db.password': { label: () => m.jobkind_db_password(), area: 'databases' },
	'restic.install': { label: () => m.jobkind_restic_install(), area: 'backups' },
	'backup.run': { label: () => m.jobkind_backup_run(), area: 'backups', heavy: true },
	'backup.check': { label: () => m.jobkind_backup_check(), area: 'backups', heavy: true },
	'backup.restore': { label: () => m.jobkind_backup_restore(), area: 'backups', heavy: true },
	'backup.restore-item': {
		label: () => m.jobkind_backup_restore_item(),
		area: 'backups',
		heavy: true
	},
	'backup.pull-dump': { label: () => m.jobkind_backup_pull_dump(), area: 'backups', heavy: true },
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
	'servers.install': { label: (host) => m.jobkind_server_install({ host }), area: 'servers' }
} as const satisfies Record<string, JobInfo>;

export type JobHead = keyof typeof JOB_KINDS;
/** A kind as a job carries it: alone, or with what it works on behind a colon. */
export type JobKind = JobHead | `${JobHead}:${string}`;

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
