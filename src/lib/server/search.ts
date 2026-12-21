// What the search window finds besides the pages: sites, apps, containers, stacks and databases.
import { SEARCH_KINDS, searchItems, type SearchItem } from '#lib/search-pages.js';
import { listApps } from './apps.js';
import { listDatabases } from './databases.js';
import { getDb, type Db } from './db/index.js';
import { listContainers } from './docker.js';
import { listSites, parseDomains } from './sites.js';
import { listStacks } from './stacks.js';

/** Docker may be off or slow: the rest is not held up for longer than this. */
const DOCKER_WAIT_MS = 3000;

type Containers = () => Promise<readonly { id: string; name: string; image: string }[]>;

/** At most this many of each kind go to the browser, however many the server has. */
export const SEARCH_PER_KIND = 20;

/** What matches the text, by kind, best first; the browser gets a few of each, never all. */
export async function searchFound(
	query: string,
	db: Db = getDb(),
	containers: Containers = listContainers,
	waitMs = DOCKER_WAIT_MS
): Promise<SearchItem[]> {
	const all = await searchList(db, containers, waitMs);
	return SEARCH_KINDS.flatMap((kind) =>
		searchItems(
			all.filter((i) => i.kind === kind),
			query,
			SEARCH_PER_KIND
		)
	);
}

export async function searchList(
	db: Db = getDb(),
	containers: Containers = listContainers,
	waitMs = DOCKER_WAIT_MS
): Promise<SearchItem[]> {
	let timer: NodeJS.Timeout | undefined;
	const running = await Promise.race([
		containers().catch(() => []),
		new Promise<[]>((done) => (timer = setTimeout(() => done([]), waitMs)))
	]);
	clearTimeout(timer);
	return [
		...listSites(db).map((s) => ({
			kind: 'site' as const,
			name: s.name,
			detail: parseDomains(s).join(', '),
			path: `/sites/${s.id}`
		})),
		...listApps(db).map((a) => ({
			kind: 'app' as const,
			name: a.name,
			detail: a.id,
			path: `/apps/${a.id}`
		})),
		...listDatabases(db).map((d) => ({
			kind: 'database' as const,
			name: d.name,
			detail: d.engine,
			path: `/databases/${d.id}`
		})),
		...listStacks(db).map((s) => ({
			kind: 'stack' as const,
			name: s.name,
			detail: '',
			path: '/docker?tab=stacks'
		})),
		...running.map((c) => ({
			kind: 'container' as const,
			name: c.name,
			detail: c.image,
			path: `/docker/${c.id}`
		}))
	];
}
