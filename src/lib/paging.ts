// Pages of a list. A list of hundreds of records (every systemd unit, every image) was drawn in
// one go, each row with its menu: slow to make on a small server and slow to wake on a phone
// (audit 2026-12-23). The table shows one page; the search looks through all of them.

/** Rows on one page of a list. */
export const PAGE_SIZE = 50;

/** One page of `list`: the wanted one, or the nearest that exists; `total` counts them all. */
export function pageOf<T>(
	list: readonly T[],
	wanted: number,
	size = PAGE_SIZE
): { rows: T[]; page: number; pages: number; total: number } {
	const total = list.length;
	// a list that pages itself (more rows asked from the server) or scrolls in its own box
	if (!Number.isFinite(size)) return { rows: [...list], page: 1, pages: 1, total };
	const pages = Math.max(1, Math.ceil(total / size));
	const page = Math.min(Math.max(1, Math.floor(wanted) || 1), pages);
	return { rows: list.slice((page - 1) * size, page * size), page, pages, total };
}

/**
 * The page a table shows. The page that was chosen belongs to the search it was chosen in: another
 * search starts on its first page again.
 */
export const pageWanted = (chosen: { page: number; query: string }, query: string): number =>
	chosen.query === query ? chosen.page : 1;
