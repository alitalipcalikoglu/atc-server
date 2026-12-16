// Pure helpers of the background-job tray: a job's kind string (see the server modules that call
// `startJob`) mapped to a human label, and the shape the `/api/jobs` list returns.
import * as m from '#lib/paraglide/messages.js';

export type JobSummary = {
	id: string;
	kind: string;
	status: 'running' | 'ok' | 'failed';
	startedAt: string;
	finishedAt: string | null;
	error: string | null;
};

const FIXED: Record<string, () => string> = {
	'apt.upgrade': m.jobkind_apt_upgrade,
	'files.copy': m.jobkind_files_copy,
	'files.move': m.jobkind_files_move,
	'files.extract': m.jobkind_files_extract,
	'files.compress': m.jobkind_files_compress,
	'docker.install': m.jobkind_docker_install,
	'fail2ban.install': m.jobkind_fail2ban_install,
	'runtime.install': m.jobkind_runtime_install,
	'restic.install': m.jobkind_restic_install,
	'rclone.install': m.jobkind_rclone_install,
	'backup.run': m.jobkind_backup_run,
	'backup.check': m.jobkind_backup_check,
	'backup.restore': m.jobkind_backup_restore,
	'backup.pull-dump': m.jobkind_backup_pull_dump,
	'backup.forget': m.jobkind_backup_forget
};

/** "docker.pull:nginx" → "İmaj indirme: nginx"; an unknown kind is shown as it is. */
export function jobLabel(kind: string): string {
	const fixed = FIXED[kind];
	if (fixed) return fixed();
	const sep = kind.indexOf(':');
	const head = sep < 0 ? kind : kind.slice(0, sep);
	const rest = sep < 0 ? '' : kind.slice(sep + 1);
	switch (head) {
		case 'docker.pull':
			return m.jobkind_docker_pull({ image: rest });
		case 'docker.create':
			return m.jobkind_docker_create({ name: rest });
		case 'docker.recreate':
			return m.jobkind_docker_recreate({ name: rest });
		case 'docker.stack':
			return m.jobkind_docker_stack({ name: rest });
		case 'remotedisk.apply':
			return m.jobkind_remotedisk({ name: rest });
		case 'caddy.cert':
			return m.jobkind_caddy_cert({ domain: rest });
		case 'system.swap':
			return m.jobkind_system_swap();
		case 'db.dump':
			return m.jobkind_db_dump();
		case 'db.restore':
			return m.jobkind_db_restore();
		case 'db.provision':
			return m.jobkind_db_provision();
		case 'db.update':
			return m.jobkind_db_update();
		case 'deploy':
			return rest.startsWith('site:') ? m.jobkind_deploy_site() : m.jobkind_deploy_app();
		default:
			return kind;
	}
}

/** Running jobs first, then the newest finished ones. */
export function sortJobs<T extends Pick<JobSummary, 'status' | 'startedAt'>>(jobs: T[]): T[] {
	return [...jobs].sort((a, b) => {
		if ((a.status === 'running') !== (b.status === 'running'))
			return a.status === 'running' ? -1 : 1;
		return b.startedAt.localeCompare(a.startedAt);
	});
}
