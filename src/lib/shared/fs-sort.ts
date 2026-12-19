// Directory listing order, shared by the agent (which pages a listing) and the panel.
export const SORT_KEYS = ['name', 'size', 'mtime'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortOrder = 'asc' | 'desc';

type Sortable = { name: string; type: string; size: number; mtime: string };

/** Directories first, then by the chosen key; ties fall back to the name. */
export function sortEntries<T extends Sortable>(
	entries: readonly T[],
	sort: SortKey,
	order: SortOrder
): T[] {
	const dir = order === 'asc' ? 1 : -1;
	const byName = (a: T, b: T): number => a.name.localeCompare(b.name);
	return [...entries].sort((a, b) => {
		const aDir = a.type === 'dir';
		if (aDir !== (b.type === 'dir')) return aDir ? -1 : 1;
		const diff =
			sort === 'size' ? a.size - b.size : sort === 'mtime' ? a.mtime.localeCompare(b.mtime) : 0;
		return (sort === 'name' ? byName(a, b) * dir : diff * dir) || byName(a, b);
	});
}
