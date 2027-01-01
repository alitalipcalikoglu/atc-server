// What an event says, kept as a message and its values instead of a finished sentence: the history
// shows it in the language of whoever reads it, the channels get it in the language of the rules.
import * as m from '#lib/paraglide/messages.js';
import { log } from '#lib/server/log.js';

const TEXTS = {
	disk_high: m.event_disk_high,
	disk_free: m.event_disk_free,
	disk_inodes_high: m.event_disk_inodes_high,
	disk_inodes_free: m.event_disk_inodes_free,
	disk_ok: m.event_disk_ok,
	disk_gone: m.event_disk_gone,
	app_disk_high: m.event_app_disk_high,
	app_disk_used: m.event_app_disk_used,
	app_disk_ok: m.event_app_disk_ok,
	app_disk_gone: m.event_app_disk_gone,
	remote_disk_back: m.event_remote_disk_back,
	remote_disk_lost: m.event_remote_disk_lost,
	no_answer: m.event_no_answer,
	remote_disk_removed: m.event_remote_disk_removed,
	remote_disk_uploads: m.event_remote_disk_uploads,
	remote_disk_uploads_body: m.event_remote_disk_uploads_body,
	remote_disk_uploaded: m.event_remote_disk_uploaded,
	cpu_high: m.event_cpu_high,
	cpu_ok: m.event_cpu_ok,
	memory_high: m.event_memory_high,
	memory_ended: m.event_memory_ended,
	memory_app_limit: m.event_memory_app_limit,
	memory_app_limit_body: m.event_memory_app_limit_body,
	memory_unknown: m.event_memory_unknown,
	memory_unknown_body: m.event_memory_unknown_body,
	memory_work: m.event_memory_work,
	memory_work_body: m.event_memory_work_body,
	memory_ended_body: m.event_memory_ended_body,
	memory_ended_stopped: m.event_memory_ended_stopped,
	memory_ended_not_stopped: m.event_memory_ended_not_stopped,
	memory_ok: m.event_memory_ok,
	agent_down: m.event_agent_down,
	agent_down_body: m.event_agent_down_body,
	agent_back: m.event_agent_back,
	service_failed: m.event_service_failed,
	service_back: m.event_service_back,
	cert_expired: m.event_cert_expired,
	cert_late: m.event_cert_late,
	cert_renewed: m.event_cert_renewed,
	logins_failed: m.event_logins_failed,
	logins_quiet: m.event_logins_quiet,
	account_signin: m.event_account_signin,
	account_signin_body: m.event_account_signin_body,
	account_password: m.event_account_password,
	account_invited: m.event_account_invited,
	account_admin: m.event_account_admin,
	account_viewer: m.event_account_viewer,
	account_deleted: m.event_account_deleted,
	account_passkey: m.event_account_passkey,
	account_two_step_off: m.event_account_two_step_off,
	account_two_step_on: m.event_account_two_step_on,
	account_recovery_codes: m.event_account_recovery_codes,
	account_username: m.event_account_username,
	account_api_key: m.event_account_api_key,
	account_changed_body: m.event_account_changed_body,
	security_updates: m.event_security_updates,
	security_updates_done: m.event_security_updates_done,
	outside_updates: m.event_outside_updates,
	outside_updates_body: m.event_outside_updates_body,
	outside_updates_done: m.event_outside_updates_done,
	deploy_ok: m.event_deploy_ok,
	deploy_ok_commit: m.event_deploy_ok_commit,
	deploy_rolled_back: m.event_deploy_rolled_back,
	deploy_failed: m.event_deploy_failed,
	deploy_never_started: m.event_deploy_never_started,
	deploy_never_started_body: m.event_deploy_never_started_body,
	deploy_cut: m.event_deploy_cut,
	deploy_cut_untouched: m.event_deploy_cut_untouched,
	deploy_cut_first: m.event_deploy_cut_first,
	deploy_cut_back: m.event_deploy_cut_back,
	deploy_cut_finished: m.event_deploy_cut_finished,
	deploy_unrecovered: m.event_deploy_unrecovered,
	deploy_recovered: m.event_deploy_recovered,
	wordpress_cut: m.event_wordpress_cut,
	wordpress_cut_gone: m.event_wordpress_cut_gone,
	wordpress_cut_left: m.event_wordpress_cut_left,
	image_other: m.event_image_other,
	image_other_bases: m.event_image_other_bases,
	image_other_same: m.event_image_other_same,
	image_other_commit: m.event_image_other_commit,
	backup_restart_failed: m.event_backup_restart_failed,
	backup_restart_failed_body: m.event_backup_restart_failed_body,
	backup_restart_ok: m.event_backup_restart_ok,
	restore_cut: m.event_restore_cut,
	restore_cut_back: m.event_restore_cut_back,
	restore_cut_look: m.event_restore_cut_look,
	restore_cut_kept: m.event_restore_cut_kept,
	docker_swap_waiting: m.event_docker_swap_waiting,
	docker_swap_waiting_body: m.event_docker_swap_waiting_body,
	docker_swap_ended: m.event_docker_swap_ended,
	docker_swap_stuck: m.event_docker_swap_stuck,
	docker_swap_stuck_body: m.event_docker_swap_stuck_body,
	docker_swap_lost: m.event_docker_swap_lost,
	docker_swap_lost_body: m.event_docker_swap_lost_body,
	docker_swap_unhealthy: m.event_docker_swap_unhealthy,
	docker_swap_unhealthy_body: m.event_docker_swap_unhealthy_body,
	restore_cut_kept_body: m.event_restore_cut_kept_body,
	restore_unsettled: m.event_restore_unsettled,
	restore_unsettled_body: m.event_restore_unsettled_body,
	run_backup: m.event_run_backup,
	run_backup_of: m.event_run_backup_of,
	run_place: m.event_run_place,
	run_check: m.event_run_check,
	run_restore: m.event_run_restore,
	run_retention: m.event_run_retention,
	run_ok: m.event_run_ok,
	run_warning: m.event_run_warning,
	run_partial: m.event_run_partial,
	run_untried: m.event_run_untried,
	run_failed: m.event_run_failed,
	run_interrupted: m.event_run_interrupted,
	app_memory_high: m.event_app_memory_high,
	app_memory_high_body: m.event_app_memory_high_body,
	app_memory_ok: m.event_app_memory_ok,
	task_muted: m.event_task_muted,
	task_failed: m.event_task_failed,
	task_unrecorded: m.event_task_unrecorded,
	task_recovered: m.event_task_recovered,
	task_done: m.event_task_done,
	server_down: m.event_server_down,
	server_refused: m.event_server_refused,
	server_changed: m.event_server_changed,
	server_other_machine: m.event_server_other_machine,
	server_up: m.event_server_up,
	server_removed: m.event_server_removed,
	server_key_unknown: m.event_server_key_unknown,
	server_key_narrow: m.event_server_key_narrow,
	server_no_panel: m.event_server_no_panel,
	server_too_old: m.event_server_too_old,
	site_down: m.event_site_down,
	site_down_body: m.event_site_down_body,
	site_up: m.event_site_up,
	site_removed: m.event_site_removed,
	site_moved: m.event_site_moved,
	site_unpublished: m.event_site_unpublished,
	site_maintenance: m.event_site_maintenance,
	watch_removed: m.event_watch_removed,
	watch_off: m.event_watch_off,
	watch_moved: m.event_watch_moved,
	watch_changed: m.event_watch_changed,
	panel_update: m.event_panel_update,
	template_update: m.event_template_update,
	images_update: m.event_images_update,
	update_reverted: m.event_update_reverted,
	address_reverted: m.event_address_reverted,
	address_not_reverted: m.event_address_not_reverted,
	update_not_reverted: m.event_update_not_reverted,
	schedule_cut: m.event_schedule_cut,
	apps_unlimited: m.event_apps_unlimited,
	apps_unlimited_body: m.event_apps_unlimited_body,
	listed: m.event_listed,
	limit_cpu: m.event_limit_cpu,
	limit_memory: m.event_limit_memory,
	limit_pids: m.event_limit_pids,
	apps_limited: m.event_apps_limited,
	workers_unlimited: m.event_workers_unlimited,
	workers_unlimited_body: m.event_workers_unlimited_body,
	workers_waiting: m.event_workers_waiting,
	workers_waiting_body: m.event_workers_waiting_body,
	workers_limited: m.event_workers_limited,
	process_restarted_panel: m.event_process_restarted_panel,
	process_restarted_agent: m.event_process_restarted_agent,
	process_end_oom: m.event_process_end_oom,
	process_end_error: m.event_process_end_error,
	process_end_signal: m.event_process_end_signal,
	process_end_timeout: m.event_process_end_timeout,
	process_end_exit: m.event_process_end_exit,
	process_end_other: m.event_process_end_other,
	process_error_panel: m.event_process_error_panel,
	process_error_agent: m.event_process_error_agent,
	process_error_body: m.event_process_error_body,
	app_folder_open: m.event_app_folder_open,
	app_folder_open_body: m.event_app_folder_open_body,
	app_folder_held: m.event_app_folder_held,
	site_rules_unreadable: m.event_site_rules_unreadable,
	site_rules_unreadable_body: m.event_site_rules_unreadable_body,
	site_rules_readable: m.event_site_rules_readable,
	site_refused: m.event_site_refused,
	site_refused_body: m.event_site_refused_body,
	caddy_behind: m.event_caddy_behind,
	caddy_behind_body: m.event_caddy_behind_body,
	caddy_filter_missing: m.event_caddy_filter_missing,
	caddy_filter_missing_body: m.event_caddy_filter_missing_body,
	caddy_filter_broken: m.event_caddy_filter_broken,
	caddy_filter_broken_body: m.event_caddy_filter_broken_body,
	caddy_filter_back: m.event_caddy_filter_back,
	caddy_caught_up: m.event_caddy_caught_up,
	site_password_tries: m.event_site_password_tries,
	site_password_quiet: m.event_site_password_quiet,
	undone_ssh: m.event_undone_ssh,
	undone_firewall: m.event_undone_firewall,
	undone_body: m.event_undone_body,
	undone_body_gone: m.event_undone_body_gone,
	undo_failed_ssh: m.event_undo_failed_ssh,
	undo_failed_firewall: m.event_undo_failed_firewall,
	undo_failed_body: m.event_undo_failed_body,
	vpn_not_reapplied: m.event_vpn_not_reapplied,
	vpn_not_reapplied_body: m.event_vpn_not_reapplied_body,
	vpn_reapplied: m.event_vpn_reapplied,
	schedule_cut_body: m.event_schedule_cut_body,
	app_stopped: m.event_app_stopped,
	app_stopped_body: m.event_app_stopped_body,
	app_loops: m.event_app_loops,
	loops_body: m.event_loops_body,
	app_by_hand: m.event_app_by_hand,
	app_lost: m.event_app_lost,
	app_lost_body: m.event_app_lost_body,
	app_steady: m.event_app_steady,
	container_stopped: m.event_container_stopped,
	container_stopped_body: m.event_container_stopped_body,
	container_memory_body: m.event_container_memory_body,
	container_loops: m.event_container_loops,
	container_loops_body: m.event_container_loops_body,
	container_steady: m.event_container_steady,
	container_by_hand: m.event_container_by_hand,
	crash_gone: m.event_crash_gone,
	crash_rule_off: m.event_crash_rule_off,
	dns_silent: m.event_dns_silent,
	held_for_backup: m.event_held_for_backup,
	dns_down: m.event_dns_down,
	dns_down_body: m.event_dns_down_body,
	dns_back: m.event_dns_back,
	uptime_late: m.event_uptime_late,
	uptime_late_body: m.event_uptime_late_body,
	uptime_late_over: m.event_uptime_late_over,
	panel_was_off: m.event_panel_was_off,
	server_was_off: m.event_server_was_off,
	was_off_body: m.event_was_off_body,
	reboot_required: m.event_reboot_required,
	reboot_required_body: m.event_reboot_required_body,
	reboot_done: m.event_reboot_done,
	updates_unwatched: m.event_updates_unwatched,
	backup_left_stopped: m.event_backup_left_stopped,
	app_memory_unwatched: m.event_app_memory_unwatched,
	backup_left_running: m.event_backup_left_running,
	backup_left_running_body: m.event_backup_left_running_body,
	backup_missed: m.event_backup_missed,
	backup_missed_body: m.event_backup_missed_body,
	backup_missed_partial_body: m.event_backup_missed_partial_body,
	backup_back: m.event_backup_back,
	backup_unwatched: m.event_backup_unwatched,
	backup_not_started: m.event_backup_not_started,
	schedule_failed: m.event_schedule_failed,
	schedule_stuck: m.event_schedule_stuck,
	schedule_stuck_body: m.event_schedule_stuck_body,
	schedule_ok: m.event_schedule_ok,
	queue_dropped: m.event_queue_dropped,
	queue_dropped_body: m.event_queue_dropped_body,
	queue_given_up: m.event_queue_given_up,
	db_log_busy: m.event_db_log_busy,
	db_log_busy_body: m.event_db_log_busy_body,
	db_log_ok: m.event_db_log_ok,
	db_ok: m.event_db_ok,
	db_broken: m.event_db_broken,
	db_broken_body: m.event_db_broken_body,
	db_links: m.event_db_links,
	db_links_body: m.event_db_links_body,
	db_links_ok: m.event_db_links_ok,
	wildcard_ok: m.event_wildcard_ok,
	wildcard_failed: m.event_wildcard_failed,
	wildcard_failed_body: m.event_wildcard_failed_body,
	wildcard_gone: m.event_wildcard_gone,
	depot_down: m.event_depot_down,
	depot_down_body: m.event_depot_down_body,
	depot_unhealthy: m.event_depot_unhealthy,
	depot_unhealthy_body: m.event_depot_unhealthy_body,
	depot_up: m.event_depot_up,
	depot_off: m.event_depot_off,
	depot_quiet: m.event_depot_quiet,
	depot_never: m.event_depot_never,
	depot_quiet_body: m.event_depot_quiet_body,
	depot_quiet_ok: m.event_depot_quiet_ok,
	depot_full: m.event_depot_full,
	depot_full_body: m.event_depot_full_body,
	depot_full_ok: m.event_depot_full_ok,
	mail_down: m.event_mail_down,
	mail_down_body: m.event_mail_down_body,
	mail_unhealthy: m.event_mail_unhealthy,
	mail_unhealthy_body: m.event_mail_unhealthy_body,
	mail_up: m.event_mail_up,
	mail_off: m.event_mail_off,
	mail_cert_ends: m.event_mail_cert_ends,
	mail_cert_ends_body: m.event_mail_cert_ends_body,
	mail_cert_fresh: m.event_mail_cert_fresh,
	mail_full: m.event_mail_full,
	mail_full_body: m.event_mail_full_body,
	mail_full_ok: m.event_mail_full_ok,
	mail_queue: m.event_mail_queue,
	mail_queue_body: m.event_mail_queue_body,
	mail_queue_ok: m.event_mail_queue_ok,
	mail_dns_undo: m.event_mail_dns_undo,
	mail_dns_undo_body: m.event_mail_dns_undo_body,
	mail_dns_undo_ok: m.event_mail_dns_undo_ok,
	mail_dns_theirs: m.event_mail_dns_theirs,
	mail_dns_theirs_body: m.event_mail_dns_theirs_body,
	mail_policy_new: m.event_mail_policy_new,
	mail_policy_new_body: m.event_mail_policy_new_body,
	mail_policy_old: m.event_mail_policy_old,
	mail_policy_old_body: m.event_mail_policy_old_body,
	audit_export_late: m.event_audit_export_late,
	audit_export_late_body: m.event_audit_export_late_body,
	audit_export_lost: m.event_audit_export_lost,
	audit_export_lost_body: m.event_audit_export_lost_body,
	audit_export_ok: m.event_audit_export_ok,
	mail_policy_ok: m.event_mail_policy_ok,
	mail_burst: m.event_mail_burst,
	mail_burst_body: m.event_mail_burst_body,
	mail_burst_over: m.event_mail_burst_over,
	cert_missing: m.event_cert_missing,
	cert_missing_body: m.event_cert_missing_body,
	cert_there: m.event_cert_there,
	clock_unsynced: m.event_clock_unsynced,
	clock_unsynced_body: m.event_clock_unsynced_body,
	clock_synced: m.event_clock_synced,
	patch_failed: m.event_patch_failed,
	patch_failed_body: m.event_patch_failed_body,
	patch_ok: m.event_patch_ok,
	patch_off: m.event_patch_off,
	container_unhealthy: m.event_container_unhealthy,
	container_unhealthy_body: m.event_container_unhealthy_body,
	container_healthy: m.event_container_healthy,
	container_not_running: m.event_container_not_running,
	channel_dead: m.event_channel_dead,
	channel_dead_body: m.event_channel_dead_body,
	channel_back: m.event_channel_back,
	channel_gone: m.event_channel_gone,
	channel_filter_damaged: m.event_channel_filter_damaged,
	channel_filter_damaged_body: m.event_channel_filter_damaged_body,
	channel_filter_ok: m.event_channel_filter_ok,
	panel_update_failed: m.event_panel_update_failed,
	panel_update_rolled_back: m.event_panel_update_rolled_back,
	panel_update_body: m.event_panel_update_body,
	reason_of: m.event_reason_of,
	both: m.event_both,
	test: m.event_test,
	test_body: m.event_test_body,
	keyword_missing: m.event_keyword_missing,
	keyword_redirect: m.event_keyword_redirect,
	no_answer_within: m.event_no_answer_within,
	channel_off: m.event_channel_off,
	no_browser: m.event_no_browser,
	push_keys: m.event_push_keys,
	receiver_gone: m.event_receiver_gone,
	subscription_gone: m.event_subscription_gone,
	rejected: m.event_rejected
} as const;
export type EventTextId = keyof typeof TEXTS;
export type EventLanguage = 'tr' | 'en';
/** A value is shown as it is, or is a text of its own (the name of a backup run). */
type Value = string | number | Said;
export type Said = { id: EventTextId; params: Record<string, Value> };
/** A plain string is text of the user's or of a program (a task's output), never translated. */
export type EventText = string | Said;

type ParamsOf<K extends EventTextId> = {
	[P in keyof Parameters<(typeof TEXTS)[K]>[0]]: Value;
};
export const say = <K extends EventTextId>(
	id: K,
	...params: keyof ParamsOf<K> extends never ? [] : [ParamsOf<K>]
): Said => ({ id, params: params[0] ?? {} });

/** The values of a text that are the words of a program that failed, or where an administrator was. */
const RAW_VALUES = ['error', 'reason', 'problems', 'list', 'ip', 'device'];
/** For who may only look: such words are left out, and what follows `?` in an address, often a key. */
const forLooking = (text: Said): Said => ({
	...text,
	params: Object.fromEntries(
		Object.entries(text.params).map(([k, v]): [string, Value] => {
			if (typeof v === 'object') return [k, forLooking(v)];
			if (RAW_VALUES.includes(k)) return [k, m.reader_hidden()];
			return [k, typeof v === 'string' && /^https?:/i.test(v) ? v.replace(/\?.*$/, '') : v];
		})
	)
});

export function renderText(text: EventText, locale?: EventLanguage): string {
	if (typeof text === 'string') return text;
	const params = Object.fromEntries(
		Object.entries(text.params).map(([k, v]) => [
			k,
			typeof v === 'object' ? renderText(v, locale) : String(v)
		])
	);
	const message = TEXTS[text.id] as unknown as (
		p: Record<string, string>,
		o?: { locale: EventLanguage }
	) => string;
	return message(params, locale ? { locale } : undefined);
}

/** A reason kept in a text column: plain text as it is, a message as JSON (readReason gives it back). */
export const storeReason = (reason: EventText): string =>
	typeof reason === 'string' ? reason.slice(0, 500) : JSON.stringify(reason);
/** The stored reason in the reader's language. */
export function readReason(stored: string | null): string | null {
	if (!stored?.startsWith('{"id":')) return stored;
	try {
		const said = JSON.parse(stored) as Said;
		return said.id in TEXTS ? renderText(said) : stored;
	} catch {
		return stored;
	}
}

const hidden = (body: string): string => (body === '' ? '' : m.reader_hidden());

export type StoredText = { title: EventText; body: EventText };
/**
 * The stored text in the reader's language; events from before it was kept show what they said.
 * `full`: whoever reads it is an administrator.
 */
export function eventText(
	row: { title: string; body: string; text: string | null },
	full = true
): { title: string; body: string } {
	if (row.text) {
		try {
			const t = JSON.parse(row.text) as StoredText;
			if (!full)
				return {
					title: renderText(typeof t.title === 'string' ? t.title : forLooking(t.title)),
					// a plain string is what a program or a task wrote
					body: typeof t.body === 'string' ? hidden(t.body) : renderText(forLooking(t.body))
				};
			return { title: renderText(t.title), body: renderText(t.body) };
		} catch (err) {
			// a text of a newer version after going back to this one
			log.warn({ err }, 'event text unreadable, shown as it was sent');
		}
	}
	return { title: row.title, body: full ? row.body : hidden(row.body) };
}
