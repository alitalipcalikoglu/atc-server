// Shared notification vocabulary (server + UI).
export const SEVERITIES = ['info', 'warning', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const severityRank: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export const EVENT_KINDS = [
	'account.signin',
	'account.changed',
	'agent.down',
	'agent.workers',
	'app.folder',
	'panel.down',
	'process.restarted',
	'process.error',
	'dns.down',
	'disk.high',
	'disk.disconnected',
	'disk.uploads',
	'app.disk',
	'app.memory',
	'task.failed',
	'task.done',
	'cpu.high',
	'memory.high',
	'memory.ended',
	'service.failed',
	'app.crashed',
	'container.crashed',
	'site.down',
	'server.down',
	'site.rules',
	'caddy.behind',
	'caddy.filter',
	'site.password',
	'uptime.late',
	'cert.late',
	'cert.failed',
	'cert.missing',
	'clock.unsynced',
	'patch.failed',
	'container.unhealthy',
	'notify.undelivered',
	'panel.update',
	'deploy.finished',
	'deploy.recovery',
	'backup.finished',
	'backup.missed',
	'backup.restart',
	'restore.interrupted',
	'docker.swap',
	'security.updates',
	'security.undone',
	'reboot.required',
	'update.available',
	'store.update',
	'depot.down',
	'depot.quiet',
	'depot.full',
	'mail.down',
	'mail.cert',
	'mail.full',
	'mail.burst',
	'mail.queue',
	'mail.dns',
	'mail.policy',
	'db.integrity',
	'db.standby',
	'schedule.interrupted',
	'schedule.failed',
	'audit.export',
	'login.failed',
	'test'
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const CHANNEL_KINDS = ['smtp', 'telegram', 'webpush', 'webhook', 'ntfy'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export type EventState = 'firing' | 'resolved' | 'oneshot';

/** What a channel receives. */
export type Message = {
	kind: EventKind;
	key: string;
	severity: Severity;
	state: EventState;
	title: string;
	body: string;
	data: Record<string, unknown>;
	at: string;
	/** How severe the alert was whose end this tells. */
	closes?: Severity;
	/** Set when several messages were folded into one delivery. */
	digest?: Message[];
};
