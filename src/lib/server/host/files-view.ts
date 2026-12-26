// The file manager's page data: one directory listing (sorted, paged) plus the files an app's
// release carries for configuration. Used by the Files page and by an app's Files tab.
import { posix } from 'node:path';
import { z } from 'zod';
import { agent } from '#lib/server/agent/client.js';
import { Cached } from '#lib/server/platform/cache.js';
import { config } from '#lib/server/config.js';
import {
	CONFIG_FILE_NAMES,
	PAGE_SIZE,
	SORT_KEYS,
	confinePath,
	joinPath,
	normalizePath,
	type ListQuery,
	type SortKey,
	type SortOrder
} from '#lib/files.js';
import { absPath, type FsEntry } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { isBusy } from '#lib/server/platform/busy.js';

const querySchema = z.object({
	path: absPath.transform(normalizePath).catch('/'),
	hidden: z.enum(['0', '1']).catch('1'),
	sort: z.enum(SORT_KEYS).catch('name'),
	order: z.enum(['asc', 'desc']).catch('asc'),
	page: z.coerce.number().int().min(1).max(100_000).catch(1)
});

const statDir = (path: string) => agent.call('fs.stat', { path });
// The agent reads one page of a directory (stat'ing only that page when sorted by name); moving
// between pages and orders of the same directory within a few seconds reuses what was read. Every
// write the panel makes (file actions, uploads, the editor, deploys) drops the cache, and so does
// "Yenile" of each file manager.
const listingCache = new Cached(
	'fs.list',
	['files', 'app', 'site'],
	10_000,
	(path: string, hidden: boolean, sort: SortKey, order: SortOrder, page: number) =>
		agent.call('fs.list', {
			path,
			hidden,
			sort,
			order,
			offset: (page - 1) * PAGE_SIZE,
			limit: PAGE_SIZE
		})
);
export const invalidateListings = (): void => listingCache.invalidate();

export type FileListData = {
	query: ListQuery;
	/** The directory the listing may not leave ("/" on the Files page, the app directory on its tab). */
	root: string;
	socketPath: string;
	agentDown: boolean;
	/** `not_found` and `forbidden` keep the breadcrumb usable; anything else is shown as is. */
	loadError: { code: string; message: string } | null;
	dir: Awaited<ReturnType<typeof statDir>> | null;
	total: number;
	entries: FsEntry[];
	/** The server's time when the listing was read: file times are told relative to it, never to the
	 * browser's clock, which may be off. */
	serverNow: string;
	/** False for a directory too big to put in order: its pages come in the order stored on disk. */
	sorted: boolean;
};

/**
 * Reads path/hidden/sort/order/page from the URL; a path outside `root` falls back to the root.
 * Without a `path` in the URL the listing opens at `start` (an app's current release) when given.
 */
export async function loadFileList(
	url: URL,
	root = '/',
	start?: string | null
): Promise<FileListData> {
	const q = querySchema.parse(Object.fromEntries(url.searchParams));
	const first = !url.searchParams.has('path') && start ? normalizePath(start) : q.path;
	const query: ListQuery = { ...q, path: confinePath(root, first), hidden: q.hidden === '1' };
	const base: FileListData = {
		query,
		root: normalizePath(root),
		socketPath: config.AGENT_SOCKET,
		agentDown: false,
		loadError: null,
		dir: null,
		total: 0,
		entries: [],
		serverNow: new Date().toISOString(),
		sorted: true
	};
	try {
		const [dir, list] = await Promise.all([
			statDir(query.path),
			listingCache.get(query.path, query.hidden, query.sort, query.order, query.page)
		]);
		base.dir = dir;
		base.total = list.total;
		base.entries = list.entries;
		base.sorted = list.sorted !== false;
	} catch (err) {
		if (err instanceof AgentError) base.loadError = { code: err.code, message: err.message };
		// too much under way: the text says to try again, not that the agent is down
		else if (isBusy(err)) base.loadError = { code: 'busy', message: err.message };
		else base.agentDown = true;
	}
	return base;
}

export type ConfigFile = {
	name: string;
	/** Where the file is read and written: the link's target for a file kept under shared/. */
	path: string;
	size: number;
	mtime: string;
	/** Kept across deploys: the release holds a link into the app's shared/ folder. */
	shared: boolean;
};

/** The configuration files present in a release directory, in the fixed order of the candidates. */
export async function configFiles(releaseDir: string): Promise<ConfigFile[]> {
	const found = await Promise.all(
		CONFIG_FILE_NAMES.map(async (name): Promise<ConfigFile | null> => {
			const path = joinPath(releaseDir, name);
			const st = await agent.call('fs.stat', { path }).catch(() => null);
			if (st?.type === 'file') return { name, path, size: st.size, mtime: st.mtime, shared: false };
			// a file made persistent is a link into shared/: list and edit what it points at, so saving
			// it does not replace the link with a copy that the next deploy drops
			if (st?.type !== 'symlink' || !st.target) return null;
			const target = posix.resolve(releaseDir, st.target);
			const real = await agent.call('fs.stat', { path: target }).catch(() => null);
			return real?.type === 'file'
				? { name, path: target, size: real.size, mtime: real.mtime, shared: true }
				: null;
		})
	);
	return found.filter((f): f is ConfigFile => f !== null);
}
