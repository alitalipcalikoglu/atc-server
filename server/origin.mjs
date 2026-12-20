// Whether a request was sent by the panel's own pages. One rule for form posts (the app) and for
// the terminal's WebSocket (server/index.mjs).

/**
 * The panel's configured address, or the address the request itself came to: behind a proxy that
 * ends TLS, and when the panel is opened by IP, the two differ in scheme or name.
 * @param {string | null | undefined} from the Origin header
 * @param {{ origin?: string, host?: string | null }} own
 */
export function isOwnOrigin(from, { origin, host }) {
	if (!from) return false;
	if (origin && from === origin) return true;
	if (!host) return false;
	try {
		const url = new URL(from);
		return /^https?:$/.test(url.protocol) && url.host === host.toLowerCase();
	} catch {
		return false;
	}
}
