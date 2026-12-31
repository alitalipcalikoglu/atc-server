import type {
	BackupIssue,
	BackupTab,
	CheckPresetId,
	CronPresetId,
	RepoKind,
	RetentionPresetId,
	RunError,
	RunStatus,
	SnapshotFilter
} from '#lib/backups.js';
import { IMAGE_TAG, runKind, runTone, STACK_TAG_PREFIX } from '#lib/backups.js';
import type { Tone } from '#lib/components/app/tone.js';
import { runLength } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';

export const tabLabels: Record<BackupTab, () => string> = {
	overview: m.backup_tab_overview,
	snapshots: m.backup_tab_snapshots,
	coverage: m.backup_tab_coverage,
	plan: m.backup_tab_plan,
	repository: m.backup_tab_repository,
	service: m.backup_tab_service
};

export const filterLabels: Record<SnapshotFilter, () => string> = {
	all: m.backup_filter_all,
	files: m.backup_filter_files,
	db: m.backup_filter_db,
	docker: m.backup_filter_docker
};

/** The disk a repository is on. SFTP and S3 ones come from versions that connected them directly. */
export function repoDisk(r: { kind: RepoKind; mount: string | null }): string {
	if (r.kind === 'sftp') return m.backup_repo_sftp();
	if (r.kind === 's3') return m.backup_repo_s3();
	if (r.kind === 'rest') return m.backup_repo_rest();
	return r.mount ? (r.mount.split('/').at(-1) ?? r.mount) : m.path_picker_this_server();
}

const presetLabels: Record<CronPresetId, () => string> = {
	nightly: m.backup_preset_nightly,
	six_hours: m.backup_preset_six_hours,
	weekly: m.backup_preset_weekly,
	custom: m.backup_preset_custom
};
export const presetOptions = (): { value: CronPresetId; label: string }[] =>
	(Object.keys(presetLabels) as CronPresetId[]).map((value) => ({
		value,
		label: presetLabels[value]()
	}));

const checkPresetLabels: Record<CheckPresetId, () => string> = {
	off: m.backup_check_off,
	weekly: m.backup_check_weekly,
	monthly: m.backup_check_monthly,
	custom: m.backup_preset_custom
};
export const checkPresetOptions = (): { value: CheckPresetId; label: string }[] =>
	(Object.keys(checkPresetLabels) as CheckPresetId[]).map((value) => ({
		value,
		label: checkPresetLabels[value]()
	}));

const retentionPresetLabels: Record<RetentionPresetId, () => string> = {
	balanced: m.backup_retention_balanced,
	short: m.backup_retention_short,
	long: m.backup_retention_long,
	custom: m.backup_preset_custom
};
export const retentionPresetOptions = (): { value: RetentionPresetId; label: string }[] =>
	(Object.keys(retentionPresetLabels) as RetentionPresetId[]).map((value) => ({
		value,
		label: retentionPresetLabels[value]()
	}));

export const statusLabels: Record<RunStatus, () => string> = {
	running: m.backup_status_running,
	ok: m.backup_status_ok,
	warning: m.backup_status_warning,
	partial: m.backup_status_partial,
	failed: m.backup_status_failed
};
export const triggerLabels: Record<'schedule' | 'manual', () => string> = {
	schedule: m.backup_trigger_schedule,
	manual: m.backup_trigger_manual
};

/** Database id → name map the labels read; an unknown id is shown as it is. */
export type DbNames = Readonly<Record<string, string>>;

export function runKindLabel(kind: string, names: DbNames): string {
	const k = runKind(kind);
	switch (k.kind) {
		case 'backup':
			return m.backup_kind_backup();
		case 'backupStack':
			return m.backup_kind_backup_stack({ name: k.name });
		case 'backupBefore':
			return k.name === 'all'
				? m.backup_kind_before_all()
				: m.backup_kind_before({ name: names[k.name] ?? k.name });
		case 'files':
			return m.backup_kind_files();
		case 'db':
			return m.backup_kind_db({ name: names[k.id] ?? k.id });
		case 'docker':
			return m.backup_kind_docker({ name: k.name });
		case 'place':
			return m.backup_kind_place({ name: k.name });
		case 'forget':
			return m.backup_kind_forget();
		case 'check':
			return m.backup_kind_check();
		case 'restore':
			return m.backup_kind_restore();
		default:
			return kind;
	}
}

export function tagLabel(tag: string, names: DbNames): string {
	if (tag === 'files') return m.backup_kind_files();
	if (tag === 'inconsistent') return m.backup_tag_inconsistent();
	if (tag === 'warm') return m.backup_tag_warm();
	if (tag === 'partial') return m.backup_tag_one_stack();
	if (tag.startsWith(STACK_TAG_PREFIX)) {
		const name = tag.slice(STACK_TAG_PREFIX.length);
		return name.includes(':')
			? runKindLabel(`backup:before:${name}`, names)
			: m.backup_kind_docker({ name });
	}
	if (tag.startsWith('db:')) return m.backup_kind_db({ name: names[tag.slice(3)] ?? tag.slice(3) });
	const docker = runKind(tag);
	if (docker.kind === 'docker') return m.backup_kind_docker({ name: docker.name });
	if (tag === IMAGE_TAG) return m.backup_tag_image();
	if (tag.startsWith('service:')) return m.backup_kind_db({ name: tag.slice(8) });
	return tag;
}

export const issueTitles: Record<BackupIssue, () => string> = {
	failed: m.home_backup_failed,
	partial: m.home_backup_partial,
	stale: m.home_backup_stale,
	deletable: m.home_backup_deletable
};

/** Run length of a backup (src/lib/format.ts runLength). */
export const durationLabel = runLength;

/** The error of a run: the panel's own two in the user's language, everything else as restic said it. */
const runErrors: Record<RunError, () => string> = {
	interrupted: m.backup_run_interrupted,
	stopped: m.backup_run_stopped
};
export const runErrorLabel = (error: string): string =>
	error in runErrors ? runErrors[error as RunError]() : error;
/** A tag that says something is wrong with the snapshot is shown in the warning colour. */
export const tagTone = (tag: string): Tone => (tag === 'inconsistent' ? 'warn' : 'muted');
/** Badge of a run; one the user stopped did not fail. */
export const runState = (r: {
	status: RunStatus;
	error: string | null;
}): { tone: Tone; text: string } =>
	r.error === ('stopped' satisfies RunError)
		? { tone: 'muted', text: m.job_stopped() }
		: { tone: runTone(r.status), text: statusLabels[r.status]() };
