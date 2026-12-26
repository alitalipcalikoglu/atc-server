// Tells the server to forget what it kept of a page's data, before a refresh button reads it again.
import { track } from '#lib/loading.svelte.js';
import type { RefreshScope } from '#lib/refresh.js';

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
