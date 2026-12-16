// The Caddy configuration the installer starts with: the panel alone. Once the panel runs it owns
// /etc/caddy/atc.json (src/lib/server/caddy/config.ts, every hosted site included), so an update must
// leave that file as it is.

/** @param {{ port: number, domain: string, ssl: boolean }} a */
export function panelOnlyConfig({ port, domain, ssl }) {
	const upstream = { handler: 'reverse_proxy', upstreams: [{ dial: `127.0.0.1:${port}` }] };
	const route = domain
		? { match: [{ host: [domain] }], handle: [upstream], terminal: true }
		: { handle: [upstream], terminal: true };
	return {
		admin: { listen: 'unix//run/caddy/admin.sock|0600' },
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
