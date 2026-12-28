// Pure helpers of the background-job tray: a job's kind string (see the server modules that call
// `startJob`) mapped to a human label, and the shape the `/api/jobs` list returns.
import type { Tone } from '#lib/components/app/tone.js';
import * as m from '#lib/paraglide/messages.js';

export type JobSummary = {
	id: string;
	kind: string;
	status: 'running' | 'ok' | 'failed';
	startedAt: string;
	finishedAt: string | null;
	error: string | null;
	/** The user may stop it. */
	cancellable: boolean;
};

/** The jobs that ended between two lists. One that came and went unseen, or is gone, counts as well. */
export function endedJobs(
	before: readonly Pick<JobSummary, 'id' | 'status'>[],
	after: readonly Pick<JobSummary, 'id' | 'status'>[]
): string[] {
	const now = new Map(after.map((j) => [j.id, j.status]));
	const known = new Set(before.map((j) => j.id));
	return [
		...before.filter((j) => j.status === 'running' && now.get(j.id) !== 'running'),
		...after.filter((j) => j.status !== 'running' && !known.has(j.id))
	].map((j) => j.id);
}

/**
 * The panel's own update runs in the agent, not in the job registry; the tray lists it under this
 * kind with the id `panel-update:<run id>` and shows its progress instead of a job log.
 */
export const PANEL_UPDATE_KIND = 'panel.update';
/** An update that waits for running work to end (update-wait.ts). */
export const PANEL_WAIT_KIND = 'panel.update.wait';
/** One mail sent to try the way out: what the other server answered is explained. */
export const MAIL_TEST_KIND = 'mail.test';
const PANEL_UPDATE_PREFIX = 'panel-update:';
export const panelUpdateJobId = (runId: string): string => `${PANEL_UPDATE_PREFIX}${runId}`;
/** The update run behind a tray entry, or null for an ordinary job. */
export const panelUpdateRunId = (jobId: string): string | null =>
	jobId.startsWith(PANEL_UPDATE_PREFIX) ? jobId.slice(PANEL_UPDATE_PREFIX.length) : null;

/** The error of a job the user stopped; not a failure. */
export const JOB_STOPPED = 'stopped';
/** The error of a job that was running when the panel stopped. */
export const JOB_INTERRUPTED = 'interrupted';
const states: Record<JobSummary['status'], { tone: Tone; text: () => string }> = {
	running: { tone: 'info', text: m.job_running },
	ok: { tone: 'ok', text: m.job_ok },
	failed: { tone: 'err', text: m.job_failed }
};
export const jobFailed = (j: Pick<JobSummary, 'status' | 'error'>): boolean =>
	j.status === 'failed' && j.error !== JOB_STOPPED && j.error !== JOB_INTERRUPTED;
/** Badge of a job. */
export function jobState(j: Pick<JobSummary, 'status' | 'error'>): { tone: Tone; text: string } {
	if (j.status === 'failed' && j.error === JOB_INTERRUPTED)
		return { tone: 'warn', text: m.job_interrupted() };
	if (j.status === 'failed' && !jobFailed(j)) return { tone: 'muted', text: m.job_stopped() };
	const { tone, text } = states[j.status];
	return { tone, text: text() };
}

const FIXED: Record<string, () => string> = {
	[PANEL_UPDATE_KIND]: m.jobkind_panel_update,
	[PANEL_WAIT_KIND]: m.jobkind_panel_update_wait,
	'panel.pm2': m.jobkind_panel_pm2,
	'apt.upgrade': m.jobkind_apt_upgrade,
	'files.copy': m.jobkind_files_copy,
	'files.move': m.jobkind_files_move,
	'files.delete': m.jobkind_files_delete,
	'files.perms': m.jobkind_files_perms,
	'files.extract': m.jobkind_files_extract,
	'files.compress': m.jobkind_files_compress,
	'docker.install': m.jobkind_docker_install,
	'fail2ban.install': m.jobkind_fail2ban_install,
	'quota.enable': m.jobkind_quota_enable,
	'runtime.install': m.jobkind_runtime_install,
	'php.install': m.jobkind_php_install,
	'php.remove': m.jobkind_php_remove,
	'restic.install': m.jobkind_restic_install,
	'rclone.install': m.jobkind_rclone_install,
	'caddy.filter': m.jobkind_caddy_filter,
	'backup.run': m.jobkind_backup_run,
	'backup.check': m.jobkind_backup_check,
	'backup.restore': m.jobkind_backup_restore,
	'backup.restore-item': m.jobkind_backup_restore_item,
	'backup.pull-dump': m.jobkind_backup_pull_dump,
	'backup.forget': m.jobkind_backup_forget,
	'backup.wipe': m.jobkind_backup_wipe,
	'backup.repair': m.jobkind_backup_repair,
	'system.locale': m.jobkind_system_locale,
	'deps.check': m.jobkind_deps_check,
	'vpn.apply': m.jobkind_vpn_apply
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
		case 'servers.install':
			return m.jobkind_server_install({ host: rest });
		case 'caddy.cert':
			return m.jobkind_caddy_cert({ domain: rest });
		case 'system.swap':
			return m.jobkind_system_swap();
		case 'app.wordpress':
			return m.jobkind_app_wordpress({ name: rest });
		case 'app.delete':
			return m.jobkind_app_delete({ name: rest });
		case 'site.delete':
			return m.jobkind_site_delete({ name: rest });
		case 'app.script':
			return m.jobkind_app_script();
		case 'db.dump':
			return m.jobkind_db_dump();
		case 'db.restore':
		case 'db.copy':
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
