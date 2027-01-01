// Version tags of the database engines' official images, read from Docker Hub so the create dialog
// offers a list instead of a free image field (a tag is only ever appended to the engine's fixed
// repository). Major and minor tags only (18, 17.2); the newest pages are enough because
// every maintained line gets rebuilt regularly. Cached per repository for an hour.
import { youngerThan } from '#lib/shared/age.js';
import { fake } from '#lib/server/fake.js';
import { keepNewest } from '#lib/server/platform/cache.js';
import { jsonBody, safeFetch } from '#lib/server/platform/safe-fetch.js';

const VERSION_TAG = /^\d+(\.\d+)?$/;
const PAGES = 3;
const PAGE_SIZE = 100;
const MAX = 40;
const TTL_MS = 3_600_000;
const BODY_CAP = 4 * 1024 * 1024;

const FAKE: Record<string, string[]> = {
	postgres: ['18', '17', '16', '15'],
	mysql: ['9', '9.7', '8.4'],
	mariadb: ['11.8', '11.4', '10.11'],
	mongo: ['9.0', '8.0', '7.0'],
	redis: ['8', '7.4', '7.2'],
	'valkey/valkey': ['9', '8.1', '8.0']
};

const cache = new Map<string, { at: number; versions: string[] }>();

/** Docker Hub API path of a repository: official images live under `library/`. */
export function hubRepository(repo: string): string {
	return repo.includes('/') ? repo : `library/${repo}`;
}

/** Newest first: 18 > 17.2 > 17 > 16.1 (a bare major sorts above its minors). */
export function sortVersions(tags: Iterable<string>): string[] {
	const parts = (t: string) => t.split('.').map(Number);
	return [...new Set(tags)].sort((a, b) => {
		const [x, y] = [parts(a), parts(b)];
		for (let i = 0; i < Math.max(x.length, y.length); i++) {
			const [xi, yi] = [x[i] ?? Infinity, y[i] ?? Infinity];
			if (xi !== yi) return yi > xi ? 1 : -1;
		}
		return 0;
	});
}

/** Version tags of `repo` (e.g. `postgres`, `valkey/valkey`), newest first, at most 40. */
export async function listImageVersions(repo: string, now = Date.now()): Promise<string[]> {
	if (fake()) return FAKE[repo] ?? [];
	const hit = cache.get(repo);
	if (hit && youngerThan(hit.at, TTL_MS, now)) return hit.versions;
	const found = new Set<string>();
	for (let page = 1; page <= PAGES; page++) {
		const url =
			`https://hub.docker.com/v2/repositories/${hubRepository(repo)}/tags` +
			`?page_size=${PAGE_SIZE}&page=${page}&ordering=last_updated`;
		const res = await safeFetch(
			url,
			{
				method: 'GET',
				headers: { accept: 'application/json' },
				timeoutMs: 15_000,
				maxBytes: BODY_CAP
			},
			{ hostSuffixes: ['hub.docker.com'] }
		);
		if (res.status !== 200) throw new Error(`docker hub ${res.status}`);
		const data = jsonBody<{ next?: string | null; results?: { name: string }[] }>(res);
		for (const t of data.results ?? []) if (VERSION_TAG.test(t.name)) found.add(t.name);
		if (!data.next) break;
	}
	const versions = sortVersions(found).slice(0, MAX);
	cache.delete(repo);
	cache.set(repo, { at: now, versions });
	keepNewest(cache, 200, TTL_MS);
	return versions;
}
