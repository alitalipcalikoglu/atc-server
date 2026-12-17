// Generates the whole Caddy JSON config from the panel's site list. Pure: no I/O, unit-tested.
// The agent loads it atomically (`caddy.config.load`) and persists it to /etc/caddy/atc.json.
import { z } from 'zod';

export const domainSchema = z
	.string()
	.trim()
	.toLowerCase()
	.min(1)
	.max(253)
	.regex(/^(?!-)(\*\.)?([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/, 'invalid domain');

export const siteSchema = z.object({
	id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
	domains: z.array(domainSchema).min(1).max(20),
	kind: z.enum(['static', 'proxy']),
	/** static: document root. */
	root: z.string().startsWith('/').optional(),
	/** proxy: host:port, usually 127.0.0.1:<port>; without one the site answers 503. */
	upstream: z
		.string()
		.regex(/^[a-z0-9.-]+:\d{1,5}$/)
		.optional(),
	tls: z.enum(['auto', 'none']).default('auto'),
	/** static: serve index.html for unknown paths (single-page apps). */
	spa: z.boolean().default(false),
	enabled: z.boolean().default(true)
});
export type Site = z.infer<typeof siteSchema>;

export type PanelSite = { domain: string | null; port: number; tls: boolean };

export const CADDY_ADMIN_LISTEN = 'unix//run/caddy/admin.sock|0600';
/** Keeps proxied WebSockets (the root terminal) open across config reloads. */
export const STREAM_CLOSE_DELAY = '10m';

type Route = Record<string, unknown>;

function proxyHandler(upstream: string, opts: { websocketFriendly?: boolean } = {}): Route {
	return {
		handler: 'reverse_proxy',
		upstreams: [{ dial: upstream }],
		...(opts.websocketFriendly ? { stream_close_delay: STREAM_CLOSE_DELAY } : {}),
		headers: { request: { set: { 'X-Forwarded-Proto': ['{http.request.scheme}'] } } }
	};
}

const ENCODE: Route = {
	handler: 'encode',
	encodings: { gzip: {}, zstd: {} },
	prefer: ['zstd', 'gzip']
};
const HIDE = ['.git', '.env'];

function staticHandlers(root: string, spa: boolean): Route[] {
	const fileServer: Route = { handler: 'file_server', root, hide: HIDE };
	if (!spa) return [ENCODE, fileServer];
	// try_files {path} /index.html
	return [
		ENCODE,
		{
			handler: 'subroute',
			routes: [
				{
					match: [{ file: { root, try_files: ['{http.request.uri.path}', '/index.html'] } }],
					handle: [{ handler: 'rewrite', uri: '{http.matchers.file.relative}' }]
				},
				{ handle: [fileServer] }
			]
		}
	];
}

function siteRoute(site: Site): Route {
	const handle =
		site.kind === 'static'
			? staticHandlers(site.root ?? '/', site.spa)
			: site.upstream
				? [ENCODE, proxyHandler(site.upstream, { websocketFriendly: true })]
				: [{ handler: 'static_response', status_code: 503, headers: { 'Retry-After': ['10'] } }];
	return { '@id': `site-${site.id}`, match: [{ host: site.domains }], handle, terminal: true };
}

export function generateCaddyConfig(panel: PanelSite, sites: Site[]): Record<string, unknown> {
	const active = sites.filter((s) => s.enabled);
	const routes: Route[] = active.map(siteRoute);
	const panelUpstream = `127.0.0.1:${panel.port}`;
	if (panel.domain)
		routes.unshift({
			'@id': 'panel',
			match: [{ host: [panel.domain] }],
			handle: [proxyHandler(panelUpstream, { websocketFriendly: true })],
			terminal: true
		});
	else
		routes.push({
			'@id': 'panel',
			handle: [proxyHandler(panelUpstream, { websocketFriendly: true })],
			terminal: true
		});

	const anyTls = (panel.domain && panel.tls) || active.some((s) => s.tls === 'auto');
	const skip = [
		...(panel.domain && !panel.tls ? [panel.domain] : []),
		...active.filter((s) => s.tls === 'none').flatMap((s) => s.domains)
	];
	const server: Record<string, unknown> = {
		listen: anyTls ? [':80', ':443'] : [':80'],
		routes,
		logs: { default_logger_name: 'access' }
	};
	if (skip.length) server.automatic_https = { skip };
	return {
		admin: { listen: CADDY_ADMIN_LISTEN },
		logging: {
			logs: {
				access: {
					writer: {
						output: 'file',
						filename: '/var/log/caddy/access.log',
						roll_size_mb: 50,
						roll_keep: 5
					},
					encoder: { format: 'json' }
				}
			}
		},
		apps: { http: { servers: { atc: server } } }
	};
}
