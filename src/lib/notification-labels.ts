import type { ChannelKind, EventKind, Severity } from '#lib/shared/notify.js';
import { EVENT_KINDS, SEVERITIES } from '#lib/shared/notify.js';
import type { DeliveryState, NotificationTab, SeverityFilter } from '#lib/notifications.js';
import * as m from '#lib/paraglide/messages.js';

export const tabLabels: Record<NotificationTab, () => string> = {
	channels: m.notif_tab_channels,
	rules: m.notif_tab_rules,
	events: m.notif_tab_events,
	browser: m.notif_tab_browser
};

export const severityLabels: Record<Severity, () => string> = {
	info: m.notif_severity_info,
	warning: m.notif_severity_warning,
	critical: m.notif_severity_critical
};
export const severityOptions = (): { value: Severity; label: string }[] =>
	SEVERITIES.map((value) => ({ value, label: severityLabels[value]() }));
export const severityFilterLabels: Record<SeverityFilter, () => string> = {
	all: m.notif_filter_all,
	...severityLabels
};

export const channelKindLabels: Record<ChannelKind, () => string> = {
	smtp: m.notif_kind_smtp,
	telegram: m.notif_kind_telegram,
	webhook: m.notif_kind_webhook,
	ntfy: m.notif_kind_ntfy,
	webpush: m.notif_kind_webpush
};
export const channelKindOptions = (): { value: ChannelKind; label: string }[] =>
	(Object.keys(channelKindLabels) as ChannelKind[]).map((value) => ({
		value,
		label: channelKindLabels[value]()
	}));

export const eventKindLabels: Record<EventKind, () => string> = {
	'agent.workers': m.notif_event_agent_workers,
	'process.restarted': m.notif_event_process_restarted,
	'process.error': m.notif_event_process_error,
	'app.folder': m.notif_event_app_folder,
	'site.rules': m.notif_event_site_rules,
	'caddy.behind': m.notif_event_caddy_behind,
	'caddy.filter': m.notif_event_caddy_filter,
	'site.password': m.notif_event_site_password,
	'security.undone': m.notif_event_security_undone,
	'agent.down': m.notif_event_agent_down,
	'disk.high': m.notif_event_disk_high,
	'disk.disconnected': m.notif_event_disk_disconnected,
	'disk.uploads': m.notif_event_disk_uploads,
	'app.disk': m.notif_event_app_disk,
	'app.memory': m.notif_event_app_memory,
	'task.failed': m.notif_event_task_failed,
	'task.done': m.notif_event_task_done,
	'cpu.high': m.notif_event_cpu_high,
	'memory.high': m.notif_event_memory_high,
	'memory.ended': m.notif_event_memory_ended,
	'service.failed': m.notif_event_service_failed,
	'site.down': m.notif_event_site_down,
	'server.down': m.notif_event_server_down,
	'db.standby': m.notif_event_db_standby,
	'cert.late': m.notif_event_cert_late,
	'cert.failed': m.notif_event_cert_failed,
	'deploy.finished': m.notif_event_deploy_finished,
	'deploy.recovery': m.notif_event_deploy_recovery,
	'backup.restart': m.notif_event_backup_restart,
	'restore.interrupted': m.notif_event_restore_interrupted,
	'docker.swap': m.notif_event_docker_swap,
	'backup.finished': m.notif_event_backup_finished,
	'account.signin': m.notif_event_account_signin,
	'account.changed': m.notif_event_account_changed,
	'security.updates': m.notif_event_security_updates,
	'update.available': m.notif_event_update_available,
	'store.update': m.notif_event_store_update,
	'depot.down': m.notif_event_depot_down,
	'depot.quiet': m.notif_event_depot_quiet,
	'depot.full': m.notif_event_depot_full,
	'mail.down': m.notif_event_mail_down,
	'mail.cert': m.notif_event_mail_cert,
	'mail.full': m.notif_event_mail_full,
	'mail.burst': m.notif_event_mail_burst,
	'mail.queue': m.notif_event_mail_queue,
	'mail.dns': m.notif_event_mail_dns,
	'mail.policy': m.notif_event_mail_policy,
	'db.integrity': m.notif_event_db_integrity,
	'schedule.interrupted': m.notif_event_schedule_interrupted,
	'panel.down': m.notif_event_panel_down,
	'dns.down': m.notif_event_dns_down,
	'app.crashed': m.notif_event_app_crashed,
	'container.crashed': m.notif_event_container_crashed,
	'container.unhealthy': m.notif_event_container_unhealthy,
	'cert.missing': m.notif_event_cert_missing,
	'clock.unsynced': m.notif_event_clock_unsynced,
	'patch.failed': m.notif_event_patch_failed,
	'notify.undelivered': m.notif_event_notify_undelivered,
	'panel.update': m.notif_event_panel_update,
	'uptime.late': m.notif_event_uptime_late,
	'backup.missed': m.notif_event_backup_missed,
	'reboot.required': m.notif_event_reboot_required,
	'schedule.failed': m.notif_event_schedule_failed,
	'audit.export': m.notif_event_audit_export,
	'login.failed': m.notif_event_login_failed,
	test: m.notif_event_test
};
export const eventKindOptions = (): { value: EventKind; label: string }[] =>
	EVENT_KINDS.map((value) => ({ value, label: eventKindLabels[value]() }));

export const eventStateLabels: Record<'firing' | 'resolved' | 'oneshot', () => string> = {
	firing: m.notif_state_firing,
	resolved: m.notif_state_resolved,
	oneshot: m.notif_state_oneshot
};

/** "3 bekliyor", "2 başarısız", "Çalışıyor": the delivery state of a channel in words. */
export function deliveryText(state: DeliveryState, c: { pending: number; dead: number }): string {
	switch (state) {
		case 'dead':
			return m.notif_delivery_dead({ count: c.dead });
		case 'pending':
			return m.notif_delivery_pending({ count: c.pending });
		case 'error':
			return m.notif_delivery_error();
		case 'ok':
			return m.notif_delivery_ok();
		case 'idle':
			return m.notif_delivery_idle();
	}
}
