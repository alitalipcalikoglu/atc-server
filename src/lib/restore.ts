// What an opened backup holds, as the contents page shows it. Shared by the server and the page.
export const RESTORE_KINDS = [
	'site',
	'app',
	'database',
	'docker',
	'folder',
	'panel',
	'server'
] as const;
export type RestoreKind = (typeof RESTORE_KINDS)[number];

/**
 * Parts of the panel itself that can be brought back; users, passwords and API keys are not among
 * them (nobody is locked out, no old key works again).
 */
export const PANEL_PARTS = [
	'settings',
	'git',
	'registries',
	'notifications',
	'uptime',
	'tasks',
	'vpn',
	'dns',
	'mail',
	'templates'
] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

/** Settings of the server itself; each is put back only when asked for by itself. */
export const SERVER_PARTS = ['firewall', 'ssh', 'fail2ban', 'users', 'system'] as const;
export type ServerPart = (typeof SERVER_PARTS)[number];

export type RestoreItem = {
	kind: RestoreKind;
	/** Site, app and database id; `stack:<name>` or `container:<name>`; the path of a folder; a panel or a server part. */
	id: string;
	name: string;
	/** Domains, engine, services…: what tells two items apart. */
	detail: string;
	/** It is on the server right now and gets replaced. */
	exists: boolean;
	/** Why it cannot be restored as things are; null when it can. */
	blocked: string | null;
	/** Where it lies in the opened backup, for one that has to be copied by hand. */
	files?: string;
	/** The item of the same backup it waits for (a site for its app): restored together, it can. */
	after?: { kind: RestoreKind; id: string };
};

/** Why an item cannot come back with the whole backup: not when what it waits for comes too. */
export function blockedInWhole(item: RestoreItem, items: readonly RestoreItem[]): string | null {
	const after = item.after;
	if (item.blocked === null || !after) return item.blocked;
	const first = items.find((i) => i.kind === after.kind && i.id === after.id);
	return first && first.blocked === null ? null : item.blocked;
}
export type ArchiveView = {
	runId: number;
	/** When the backup itself was made; null when its repository cannot be asked. */
	takenAt: string | null;
	openedAt: string;
	path: string;
	items: RestoreItem[];
	/**
	 * What could not be asked while the list was made, with the reason: the items that depend on it
	 * are held back for that reason, never for "not in the backup".
	 */
	unread?: { what: 'repo' | 'docker'; reason: string } | null;
	/** Stacks and containers of the backup whose record this panel cannot read: they are not in `items`. */
	unreadable: number;
};

/** What "restore everything" leaves to do by hand, in this order. */
export const RESTORE_AFTER = [
	'dns',
	'server',
	'users',
	'disks',
	'depot',
	'hooks',
	'certs',
	'missing'
] as const;
export type RestoreAfter = (typeof RESTORE_AFTER)[number];

/** Part of "restore everything": all but the settings of the server itself. */
export const inWhole = (i: Pick<RestoreItem, 'kind'>): boolean => i.kind !== 'server';
/** Tabs of an opened backup. */
export const RESTORE_TABS = ['all', ...RESTORE_KINDS] as const;
