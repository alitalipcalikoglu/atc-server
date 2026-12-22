// Whether a request was sent by the panel's own pages. One rule for form posts (the app) and for
// the terminal's WebSocket (server/index.mjs).

/**
 * The panel's configured address, or the address the request itself came to: behind a proxy that
 * ends TLS, and when the panel is opened by IP, the two differ in scheme or name.
 * @param {string | null | undefined} from the Origin header
 * A panel whose cookies travel over TLS only (`secure`) has no page on plain http: an origin there
 * is somebody on the network between, answering in the panel's name.
 * @param {{ origin?: string, host?: string | null, secure?: boolean }} own
 */
export function isOwnOrigin(from, { origin, host, secure }) {
	if (!from) return false;
	if (origin && from === origin) return true;
	if (!host) return false;
	try {
		const url = new URL(from);
		if (secure && url.protocol !== 'https:') return false;
		return /^https?:$/.test(url.protocol) && url.host === host.toLowerCase();
	} catch {
		return false;
	}
}
