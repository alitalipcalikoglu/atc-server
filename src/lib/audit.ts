// Audit log vocabulary shared by the server (src/lib/server/platform/audit-view.ts) and Settings › Audit log.
import * as m from '#lib/paraglide/messages.js';

/** Areas the action ids are grouped by: the first segment of an action names its area. */
export const AUDIT_AREAS = {
	account: ['auth', 'setup', 'account'],
	server: ['server', 'system', 'apt', 'remotedisk', 'vpn', 'tasks', 'task'],
	terminal: ['terminal'],
	services: ['service', 'process', 'jobs'],
	files: ['files'],
	sites: ['sites', 'site', 'dns'],
	servers: ['servers'],
	uptime: ['uptime'],
	apps: ['apps', 'app', 'deploy', 'git'],
	store: ['store'],
	docker: ['docker'],
	databases: ['databases'],
	mail: ['mail'],
	security: ['security'],
	backups: ['backups', 'depot'],
	notifications: ['notify', 'push'],
	settings: ['settings', 'update', 'api']
} as const satisfies Record<string, readonly string[]>;
export type AuditArea = keyof typeof AUDIT_AREAS | 'other';
export const AUDIT_AREA_IDS = [
	...(Object.keys(AUDIT_AREAS) as (keyof typeof AUDIT_AREAS)[]),
	'other'
] as const;

export const auditAreaLabels: Record<AuditArea, () => string> = {
	account: m.audit_area_account,
	server: m.nav_server,
	terminal: m.nav_terminal,
	services: m.nav_services,
	files: m.nav_files,
	sites: m.nav_sites,
	servers: m.nav_servers,
	uptime: m.nav_uptime,
	apps: m.nav_apps,
	store: m.nav_store,
	docker: m.nav_docker,
	databases: m.nav_databases,
	mail: m.nav_mail,
	security: m.nav_security,
	backups: m.nav_backups,
	notifications: m.nav_notifications,
	settings: m.nav_settings,
	other: m.audit_area_other
};

/** The area an action id belongs to. */
export function auditArea(action: string): AuditArea {
	const head = action.split('.')[0] ?? '';
	for (const [area, prefixes] of Object.entries(AUDIT_AREAS))
		if ((prefixes as readonly string[]).includes(head)) return area as AuditArea;
	return 'other';
}

/** Failed attempts end in `.failed` (guarded actions, tasks) or `.fail` (sign-in, password). */
export const AUDIT_FAILED_SUFFIXES = ['failed', 'fail'] as const;
export const auditFailed = (action: string): boolean =>
	AUDIT_FAILED_SUFFIXES.some((s) => action.endsWith(`.${s}`));
export const AUDIT_RESULTS = ['ok', 'failed'] as const;
export type AuditResult = (typeof AUDIT_RESULTS)[number];

/** One record as the page shows it. */
export type AuditRow = {
	id: number;
	at: string;
	actor: string;
	action: string;
	area: AuditArea;
	failed: boolean;
	target: string | null;
	detail: string | null;
	ip: string | null;
};

export const AUDIT_PAGE_SIZE = 50;
