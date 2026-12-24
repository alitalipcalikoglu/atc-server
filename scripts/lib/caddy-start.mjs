// The Caddy configuration the installer starts with: the panel alone. Once the panel runs it owns
// /etc/caddy/atc.json (src/lib/server/caddy/config.ts, every hosted site included), so an update must
// leave that file as it is.
import { isIP } from 'node:net';

/**
 * The address the panel is configured with. Without a domain it is opened by address: over plain
 * http the first one of a network card, as ever. Over HTTPS (the panel's page turns that on) the
 * one it has: its certificate is made for it, and behind a cloud NAT no network card names the
 * address the browser uses. Every update writes the configuration again; review: it wrote
 * `http://` with the cookies still marked for HTTPS, and nobody could sign in after an update.
 * @param {{ domain: string, ssl: boolean, saved?: string, primary: string }} a
 */
export function panelOrigin({ domain, ssl, saved, primary }) {
	const scheme = ssl ? 'https' : 'http';
	if (domain) return `${scheme}://${domain}`;
	if (!ssl) return `http://${primary}`;
	try {
		const { hostname } = new URL(saved ?? '');
		if (isIP(hostname.replace(/^\[|\]$/g, ''))) return `https://${hostname}`;
	} catch {
		/* nothing saved yet */
	}
	return `https://${primary}`;
}

/**
 * @param {{ port: number, domain: string, ssl: boolean, address?: string | null }} a `address`: the
 *   one the panel is opened at when it has no domain (the host of its origin)
 */
export function panelOnlyConfig({ port, domain, ssl, address = null }) {
	const upstream = { handler: 'reverse_proxy', upstreams: [{ dial: `127.0.0.1:${port}` }] };
	const route = domain
		? { match: [{ host: [domain] }], handle: [upstream], terminal: true }
		: { handle: [upstream], terminal: true };
	const admin = { listen: 'unix//run/caddy/admin.sock|0600' };
	// HTTPS without a domain, before the panel has loaded Caddy itself (it does so only once the
	// first account exists): Caddy's own authority signs for the address, as in the configuration
	// the panel generates. Without this a new installation answered on plain http alone, where
	// its own setup form is refused (review 2026-12-24)
	const own = !domain && ssl && address ? address.replace(/^\[|\]$/g, '') : null;
	if (own)
		return {
			admin,
			apps: {
				http: {
					servers: {
						atc: {
							listen: [':80', ':443'],
							tls_connection_policies: [{ default_sni: own }],
							routes: [
								{
									match: [{ protocol: 'http' }],
									handle: [
										{
											handler: 'static_response',
											status_code: 308,
											headers: { Location: ['https://{http.request.host}{http.request.uri}'] }
										}
									],
									terminal: true
								},
								route
							]
						}
					}
				},
				tls: {
					certificates: { automate: [own] },
					automation: { policies: [{ subjects: [own], issuers: [{ module: 'internal' }] }] }
				}
			}
		};
	return {
		admin,
		apps: {
			http: { servers: { atc: { listen: [domain && ssl ? ':443' : ':80'], routes: [route] } } }
		}
	};
}

/**
 * Whether the file has to be written: it is missing or broken, or the panel moved to another port or
 * address. In the last case the panel adds the sites again when it starts.
 * @param {string | null} current text of the file
 * @param {{ port: number, domain: string, ssl: boolean }} answers
 * @param {{ PORT?: string, DOMAIN?: string, SESSION_SECURE?: string }} before panel.env so far
 */
export function needsStartConfig(current, answers, before) {
	try {
		const routes = JSON.parse(current ?? '')?.apps?.http?.servers?.atc?.routes;
		if (!Array.isArray(routes) || routes.length === 0) return true;
	} catch {
		return true;
	}
	return (
		before.PORT !== String(answers.port) ||
		(before.DOMAIN ?? '') !== answers.domain ||
		before.SESSION_SECURE !== String(answers.ssl)
	);
}
