// What an opened backup holds, as the contents page shows it. Shared by the server and the page.
export const RESTORE_KINDS = ['site', 'app', 'database', 'docker', 'panel', 'server'] as const;
export type RestoreKind = (typeof RESTORE_KINDS)[number];

/**
 * Parts of the panel itself that can be brought back; users, passwords and API keys are not among
 * them (nobody is locked out, no old key works again).
 */
export const PANEL_PARTS = [
	'settings',
	'git',
	'notifications',
	'uptime',
	'tasks',
	'vpn',
	'dns',
	'templates'
] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

/** Settings of the server itself; each is put back only when asked for by itself. */
export const SERVER_PARTS = ['firewall', 'ssh', 'fail2ban'] as const;
export type ServerPart = (typeof SERVER_PARTS)[number];

export type RestoreItem = {
	kind: RestoreKind;
	/** Site, app and database id; `stack:<name>` or `container:<name>`; a panel or a server part. */
	id: string;
	name: string;
	/** Domains, engine, services…: what tells two items apart. */
	detail: string;
	/** It is on the server right now and gets replaced. */
	exists: boolean;
	/** Why it cannot be restored as things are; null when it can. */
	blocked: string | null;
};
export type ArchiveView = {
	runId: number;
	/** When the backup itself was made; null when its repository cannot be asked. */
	takenAt: string | null;
	openedAt: string;
	path: string;
	items: RestoreItem[];
};

/** Part of "restore everything": all but the settings of the server itself. */
export const inWhole = (i: Pick<RestoreItem, 'kind'>): boolean => i.kind !== 'server';
/** Tabs of an opened backup. */
export const RESTORE_TABS = ['all', ...RESTORE_KINDS] as const;
