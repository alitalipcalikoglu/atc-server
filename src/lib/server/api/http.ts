// Request and response helpers of the REST API that do not depend on its endpoint table.

/**
 * The body as text, or null when it is larger than `max` bytes. The size is checked while it
 * streams in (and first from Content-Length): an oversized body is never held whole in memory.
 */
export async function readLimited(request: Request, max: number): Promise<string | null> {
	const declared = Number(request.headers.get('content-length') ?? '');
	if (Number.isFinite(declared) && declared > max) return null;
	if (!request.body) return '';
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > max) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Records on one page of an API list. */
export const API_PAGE_DEFAULT = 100;
export const API_PAGE_MAX = 500;

/** One page read by the database itself (`LIMIT/OFFSET`) and the count of all records. */
export class Paged<T> {
	constructor(
		readonly items: readonly T[],
		readonly total: number
	) {}
}

/**
 * One page of a list: the records stay a plain array (as before paging), the total and the link
 * to the next page travel in headers (X-Total-Count, Link rel="next"). A database list comes as
 * `Paged` (only the page was read); a list from elsewhere (Docker) is cut here.
 */
export function pageOf<T>(
	list: readonly T[] | Paged<T>,
	{ limit, offset }: { limit: number; offset: number },
	url: URL
): { items: T[]; headers: Record<string, string> } {
	const items = list instanceof Paged ? [...list.items] : list.slice(offset, offset + limit);
	const total = list instanceof Paged ? list.total : list.length;
	const headers: Record<string, string> = { 'x-total-count': String(total) };
	if (offset + limit < total) {
		const next = new URL(url);
		next.searchParams.set('limit', String(limit));
		next.searchParams.set('offset', String(offset + limit));
		headers.link = `<${next.pathname}${next.search}>; rel="next"`;
	}
	return { items, headers };
}
