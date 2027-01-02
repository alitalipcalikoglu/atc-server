// Where every table of the panel database stands in backup and restore. Each feature that adds a
// table decides here how its records come back; the test fails on a table nobody decided about.
// Every table is in the nightly backup (the consistent copy of the whole database); the class says
// what can be brought back on its own, without replacing the whole panel.

import type { RestoreAfter } from '#lib/restore.js';
import type { SettingKey } from '#lib/server/settings.js';

export type Coverage =
	/** A part of "Panel data" on the restore page (`PANEL_PARTS`). */
	| { kind: 'part'; part: string }
	/** Comes back with its item (an app, a site, a database, a stack). */
	| { kind: 'item'; with: string }
	/**
	 * Only with the whole panel database (`atc restore`): no single restore yet. `after`: the line of
	 * the page that says so (RESTORE_AFTER).
	 */
	| { kind: 'whole'; after: RestoreAfter }
	/** History, caches and state of this server: never brought back on its own, by design. */
	| { kind: 'local' };

const part = (p: string): Coverage => ({ kind: 'part', part: p });
const item = (w: string): Coverage => ({ kind: 'item', with: w });
const whole = (after: RestoreAfter): Coverage => ({ kind: 'whole', after });
const local: Coverage = { kind: 'local' };

export const TABLE_COVERAGE: Record<string, Coverage> = {
	setting: part('settings'),
	git_account: part('git'),
	registry_account: part('registries'),
	notification_channel: part('notifications'),
	push_subscription: part('notifications'),
	app: item('app'),
	// of an app or a site, whichever it belongs to
	deploy_hook: item('app'),
	site: item('site'),
	database: item('database'),
	stack: item('stack'),
	store_install: item('stack'),
	image_app: item('stack'),
	store_template: part('templates'),
	// the passwords of data whose app is gone: they stand for volumes of this server
	store_kept: whole('depot'),
	uptime_check: part('uptime'),
	task: part('tasks'),
	remote_disk: whole('disks'),
	backup_repo: whole('disks'),
	// their backups lie on a disk of this server and are in no backup of it
	depot_client: whole('depot'),
	dns_account: part('dns'),
	dns_cert: part('dns'),
	uploaded_cert: part('dns'),
	vpn_device: part('vpn'),
	vpn_rule: part('vpn'),
	// with the stack of the mail server too, which holds the mail itself
	mail_domain: part('mail'),
	mail_account: part('mail'),
	mail_alias: part('mail'),
	// read again from the mailbox
	mail_report: local,
	api_key: whole('users'),
	remote_server: whole('depot'),
	user: whole('users'),
	passkey: whole('users'),
	deploy: local,
	deploy_recovery: local,
	audit_log: local,
	user_invite: local,
	session: local,
	login_attempt: local,
	second_factor_lock: local,
	metric_sample: local,
	schedule_state: local,
	self_sample: local,
	uptime_sample: local,
	uptime_hour: local,
	uptime_gap: local,
	task_run: local,
	usage_sample: local,
	db_dump: local,
	db_base: local,
	// of servers that go on meanwhile: a record from a backup would name a copy that is not there
	db_standby: local,
	db_witness: local,
	backup_run: local,
	// what each backup is made of here; read again from the lists in the repository when missing
	backup_set: local,
	notification_event: local,
	notification_outbox: local,
	job: local,
	job_line: local,
	job_queue: local,
	disk_reserve: local
};

/**
 * Where every setting stands; the compiler asks for a new one. `part`: a part of "Panel data" writes
 * it. `after`: the page says that it is set up again by hand. `here`: of this server, or found out
 * by the panel itself. `unfinished`: work under way, dropped from a copy that is put back
 * (scripts/lib/unfinished-work.mjs).
 */
export const SETTING_COVERAGE: Record<SettingKey, 'part' | 'after' | 'here' | 'unfinished'> = {
	app_name: 'part',
	datetime_display: 'part',
	session_days: 'part',
	session_max: 'part',
	server_note: 'part',
	public_ip: 'here',
	acme_account: 'here',
	acme_challenges: 'here',
	caddy_options: 'part',
	trusted_proxies: 'part',
	host_cookie_since: 'here',
	sessions_secure: 'here',
	unit_restarts: 'here',
	vpn_reapply: 'unfinished',
	mail_policy_ids: 'here',
	mail_dns_undo: 'unfinished',
	mail_dmarc_made: 'here',
	memory_ends_told: 'here',
	unit_ends: 'here',
	cloudflare_seen: 'here',
	cloudflare_ranges: 'here',
	caddy_accepted: 'here',
	held_certs: 'here',
	runtime_newer: 'here',
	persist_restart: 'unfinished',
	persist_moves: 'unfinished',
	wordpress_installs: 'unfinished',
	site_leftovers: 'unfinished',
	panel_routing: 'here',
	backup_plan: 'part',
	maintenance: 'part',
	nightly: 'part',
	docker_sources_enc: 'here',
	scheduler_tick: 'here',
	db_care: 'here',
	settings_unreadable: 'here',
	server_copy: 'here',
	container_leftovers: 'unfinished',
	registry_sync_due: 'here',
	retention_pending: 'unfinished',
	former_hostnames: 'here',
	server_identity: 'here',
	retention_prune_due: 'here',
	container_swaps: 'unfinished',
	restore_journal: 'unfinished',
	backup_paused: 'unfinished',
	backup_started: 'unfinished',
	backup_downtime: 'here',
	restic_pruned_at: 'here',
	notify_rules: 'part',
	vapid_keys_enc: 'part',
	heartbeat_url_enc: 'part',
	vpn: 'part',
	mail: 'part',
	depot: 'after',
	standbys: 'here',
	standby_ports: 'here',
	mail_boxes_left: 'part',
	mail_score: 'here',
	audit_export: 'part',
	audit_export_turn: 'part',
	audit_export_state: 'part',
	update_source: 'part',
	update_state: 'here',
	update_check: 'here'
};
