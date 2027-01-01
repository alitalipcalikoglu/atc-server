// The parts of the main disk the home page names, and where each is cleaned up.
export type DiskPart =
	| 'docker'
	| 'backups'
	| 'restores'
	| 'dumps'
	| 'apps'
	| 'sites'
	| 'stacks'
	| 'logs'
	| 'caches'
	| 'panel'
	| 'mirrors';

export type DiskUse = {
	used: number;
	total: number;
	/** What programs may still use: less than the rest where some is kept for root. */
	free: number;
	/** Free space below which work that fills the disk does not start. */
	reserve: number;
	low: boolean;
	/** Biggest first; null: could not be measured. `incomplete`: at least that, not all could be read. */
	parts: { part: DiskPart; bytes: number | null; incomplete: boolean }[];
	other: number;
};

export const DISK_PAGES: Record<DiskPart, string> = {
	docker: '/docker?tab=settings',
	backups: '/backups?tab=plan',
	restores: '/settings?tab=maintenance',
	dumps: '/databases',
	apps: '/apps',
	sites: '/sites',
	stacks: '/docker?tab=stacks',
	logs: '/settings?tab=maintenance',
	caches: '/settings?tab=maintenance',
	panel: '/settings?tab=updates',
	mirrors: '/apps'
};
