// The text of a list's search box lives in the address (`q`): a reload, the way back and a link
// sent to someone keep the filter (audit 2026-12-23: most lists kept it only in the component).
// The list starts from `addressQuery()`; `SearchField` writes what is typed.
import { page } from '$app/state';

export const QUERY_KEY = 'q';

/** What the address says the list is filtered by. */
export const addressQuery = (): string => page.url.searchParams.get(QUERY_KEY) ?? '';

/** The address with this query, or null when it already says so. */
export function withQuery(address: string, query: string): string | null {
	const url = new URL(address);
	const text = query.trim();
	if ((url.searchParams.get(QUERY_KEY) ?? '') === text) return null;
	if (text) url.searchParams.set(QUERY_KEY, text);
	else url.searchParams.delete(QUERY_KEY);
	return url.pathname + url.search + url.hash;
}
