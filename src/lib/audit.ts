// Audit log vocabulary shared by the server (src/lib/server/audit-view.ts) and Settings › Audit log.
import * as m from '#lib/paraglide/messages.js';

/** Areas the action ids are grouped by: the first segment of an action names its area. */
export const AUDIT_AREAS = {
	account: ['auth', 'setup', 'account'],
	server: ['server', 'system', 'apt', 'remotedisk'],
	services: ['service', 'process', 'jobs'],
	files: ['files'],
	sites: ['sites', 'site', 'dns'],
	uptime: ['uptime'],
	apps: ['apps', 'deploy', 'git'],
	docker: ['docker'],
	databases: ['databases'],
	security: ['security'],
	backups: ['backups'],
	notifications: ['notify', 'push'],
	settings: ['settings']
} as const satisfies Record<string, readonly string[]>;
export type AuditArea = keyof typeof AUDIT_AREAS | 'other';
export const AUDIT_AREA_IDS = [
	...(Object.keys(AUDIT_AREAS) as (keyof typeof AUDIT_AREAS)[]),
	'other'
] as const;

export const auditAreaLabels: Record<AuditArea, () => string> = {
	account: m.audit_area_account,
	server: m.nav_server,
	services: m.nav_services,
	files: m.nav_files,
	sites: m.nav_sites,
	uptime: m.nav_uptime,
	apps: m.nav_apps,
	docker: m.nav_docker,
	databases: m.nav_databases,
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

/** One record as the page shows it. */
export type AuditRow = {
	id: number;
	at: string;
	actor: string;
	action: string;
	area: AuditArea;
	target: string | null;
	detail: string | null;
	ip: string | null;
};

export const AUDIT_PAGE_SIZE = 50;
