// What every answer of the panel carries besides its Content-Security-Policy.

/**
 * The fixed headers. `hsts`: the seconds a browser remembers HTTPS for, on an HTTPS answer only.
 * The panel is nobody's public site: no search engine lists a page of it, a sign-in page that was
 * found through a search is where guessing begins (static/robots.txt says the same to crawlers).
 */
export function fixedHeaders(hsts: number | null): Record<string, string> {
	return {
		...(hsts === null ? {} : { 'Strict-Transport-Security': `max-age=${hsts}` }),
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'strict-origin-when-cross-origin',
		'X-Frame-Options': 'DENY',
		'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
		'X-Robots-Tag': 'noindex, nofollow'
	};
}

/**
 * A page somebody signed in to see is kept nowhere: it holds what only they may read (variables of
 * an application, the address of a database), and a copy in the browser's cache on the disk would
 * be there after the sign-out, for whoever presses "back" on a shared computer. SvelteKit says so
 * for the data it fetches while moving between pages, not for the page it renders itself.
 * An answer that names its own caching keeps it.
 */
export function pageCaching(o: {
	signedIn: boolean;
	contentType: string | null;
	cacheControl: string | null;
}): string | null {
	if (!o.signedIn || o.cacheControl !== null) return null;
	return o.contentType?.startsWith('text/html') ? 'private, no-store' : null;
}
