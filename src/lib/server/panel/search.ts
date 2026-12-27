// What the search window finds besides the pages: sites, apps, containers, stacks and databases.
import { and, asc, or, sql, type SQL } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { SEARCH_KINDS, searchItems, type SearchItem } from '#lib/search-pages.js';
import { foldText } from '#lib/fold.js';
import { Cached } from '#lib/server/platform/cache.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, database, site, stack } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker/docker.js';

/** Docker may be off or slow: the rest is not held up for longer than this. */
const DOCKER_WAIT_MS = 3000;
/** At most this many of each kind go to the browser, however many the server has. */
export const SEARCH_PER_KIND = 20;
/** Rows of a kind read for one search at most, before they are ranked. */
const SEARCH_ROWS_MAX = 500;

type Containers = () => Promise<readonly { id: string; name: string; image: string }[]>;
/** Typing asks again and again: the engine is asked at most every few seconds. */
const containerNames = new Cached('search.containers', ['docker'], 5000, () => listContainers());

/**
 * The rows that hold every word of `query` in one of `columns`, as searchItems matches them, read by
 * SQLite with the search's own folding (`atc_fold`, foldText): "izleme" finds "İzleme" there too,
 * and the row limit counts rows that match. Before: other letters
 * than ASCII read the first rows of the alphabet, and a match after them was never found.
 */
function mayMatch(query: string, columns: readonly AnySQLiteColumn[]): SQL | undefined {
	const words = foldText(query.trim()).split(/\s+/).filter(Boolean);
	if (words.length === 0) return undefined;
	const has = (w: string) => or(...columns.map((c) => sql`instr(atc_fold(${c}), ${w}) > 0`));
	return and(...words.map(has));
}

async function containersFor(containers: Containers | null, waitMs: number) {
	let timer: NodeJS.Timeout | undefined;
	const list = await Promise.race([
		(containers ? containers() : containerNames.get()).catch(() => []),
		new Promise<[]>((done) => (timer = setTimeout(() => done([]), waitMs)))
	]);
	clearTimeout(timer);
	return list;
}

/** The sites, apps, databases, stacks and containers that may match `query`, as search items. */
export async function searchList(
	db: Db = getDb(),
	containers: Containers | null = null,
	waitMs = DOCKER_WAIT_MS,
	query = ''
): Promise<SearchItem[]> {
	const running = await containersFor(containers, waitMs);
	const rows = <T>(q: { limit: (n: number) => { all: () => T[] } }) =>
		q.limit(SEARCH_ROWS_MAX).all();
	const sites = rows(
		db
			.select({ id: site.id, name: site.name, domains: site.domains })
			.from(site)
			.where(mayMatch(query, [site.name, site.domains]))
			.orderBy(asc(site.name))
	);
	const apps = rows(
		db
			.select({ id: app.id, name: app.name })
			.from(app)
			.where(mayMatch(query, [app.name, app.id]))
			.orderBy(asc(app.name))
	);
	const databases = rows(
		db
			.select({ id: database.id, name: database.name, engine: database.engine })
			.from(database)
			.where(mayMatch(query, [database.name, database.engine]))
			.orderBy(asc(database.name))
	);
	const stacks = rows(
		db
			.select({ name: stack.name })
			.from(stack)
			.where(mayMatch(query, [stack.name]))
			.orderBy(asc(stack.name))
	);
	const domains = (text: string): string => {
		try {
			const list: unknown = JSON.parse(text);
			return Array.isArray(list) ? list.filter((d) => typeof d === 'string').join(', ') : '';
		} catch {
			return '';
		}
	};
	return [
		...sites.map((s) => ({
			kind: 'site' as const,
			name: s.name,
			detail: domains(s.domains),
			path: `/sites/${s.id}`
		})),
		...apps.map((a) => ({
			kind: 'app' as const,
			name: a.name,
			detail: a.id,
			path: `/apps/${a.id}`
		})),
		...databases.map((d) => ({
			kind: 'database' as const,
			name: d.name,
			detail: d.engine,
			path: `/databases/${d.id}`
		})),
		...stacks.map((s) => ({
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

/** What matches the text, by kind, best first; the browser gets a few of each, never all. */
export async function searchFound(
	query: string,
	db: Db = getDb(),
	containers: Containers | null = null,
	waitMs = DOCKER_WAIT_MS
): Promise<SearchItem[]> {
	const all = await searchList(db, containers, waitMs, query);
	return SEARCH_KINDS.flatMap((kind) =>
		searchItems(
			all.filter((i) => i.kind === kind),
			query,
			SEARCH_PER_KIND
		)
	);
}
