// Dependency keys for scoped refreshes: a page load calls `depends(REFRESH.x)` and the card's
// RefreshButton calls `invalidate(REFRESH.x)`, so only that page's data is fetched again, never
// the layout (navigation, health, session).
import { track } from '#lib/loading.svelte.js';
export const REFRESH = {
	home: 'atc:home',
	apps: 'atc:apps',
	app: 'atc:app',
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

/** Drops the server caches of `scope` (src/lib/server/platform/cache.ts); a failure only means stale data. */
export async function bustCaches(scope: RefreshScope): Promise<void> {
	await track(
		fetch('/api/refresh', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ scope })
		})
	).catch(() => undefined);
}
