// Dependency keys for scoped refreshes: a page load calls `depends(REFRESH.x)` and the card's
// RefreshButton calls `invalidate(REFRESH.x)`, so only that page's data is fetched again, never
// the layout (navigation, health, session).

export const REFRESH = {
	home: 'atc:home',
	apps: 'atc:apps',
	app: 'atc:app',
	servers: 'atc:servers',
	sites: 'atc:sites',
	uptime: 'atc:uptime',
	site: 'atc:site',
	docker: 'atc:docker',
	store: 'atc:store',
	mail: 'atc:mail',
	container: 'atc:container',
	databases: 'atc:databases',
	database: 'atc:database',
	services: 'atc:services',
	service: 'atc:service',
	security: 'atc:security',
	notifications: 'atc:notifications',
	backups: 'atc:backups',
	server: 'atc:server',
	settings: 'atc:settings',
	files: 'atc:files',
	terminal: 'atc:terminal'
} as const;

export type RefreshScope = keyof typeof REFRESH;
