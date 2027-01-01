// Where every table of the panel database stands in backup and restore. Each feature that adds a
// table decides here how its records come back; the test fails on a table nobody decided about.
// Every table is in the nightly backup (the consistent copy of the whole database); the class says
// what can be brought back on its own, without replacing the whole panel.

import type { RestoreAfter } from '#lib/restore.js';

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
