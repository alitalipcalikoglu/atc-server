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

/**
 * Access and redirect rules of a site (stored as JSON in `site.rules`). Values reach Caddy as
 * literal strings, so nothing in them may contain `{` or `}`: Caddy would expand a placeholder
 * there (`{env.*}`, `{file.*}`), and the server-side parsers refuse both characters.
 */
export const siteRulesSchema = z.object({
	/** www: example.com → www.example.com; apex: the other way; both names must be site domains. */
	canonical: z.enum(['none', 'www', 'apex']).default('none'),
	redirects: z
		.array(
			z.object({
				from: z.string().max(512),
				to: z.string().max(2048),
				status: z.union([z.literal(301), z.literal(302)])
			})
		)
		.max(100)
		.default([]),
	/** Basic auth; hash is argon2id in PHC form. */
	auth: z
		.object({ user: z.string().max(64), hash: z.string().max(256) })
		.nullable()
		.default(null),
	/** Only these addresses or networks get through; empty means everyone. */
	allow: z.array(z.string().max(64)).max(200).default([]),
	maintenance: z
		.object({ on: z.boolean(), message: z.string().max(2000) })
		.default({ on: false, message: '' }),
	headers: z
		.array(z.object({ name: z.string().max(64), value: z.string().max(1000) }))
		.max(30)
		.default([])
});
export type SiteRules = z.infer<typeof siteRulesSchema>;
export const EMPTY_RULES: SiteRules = siteRulesSchema.parse({});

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
	enabled: z.boolean().default(true),
	rules: siteRulesSchema.optional()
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

const escapeHtml = (s: string): string =>
	s.replace(
		/[&<>"'{}]/g,
		(c) =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;',
				'{': '&#123;',
				'}': '&#125;'
			})[c] ?? c
	);

/** The page visitors see while a site is in maintenance; the text is the owner's, escaped. */
export function maintenancePage(message: string): string {
	const text = escapeHtml(
		message.trim() || 'This site is down for maintenance. Please try again later.'
	);
	const body = text
		.split(/\r?\n/)
		.map((l) => `<p>${l}</p>`)
		.join('');
	return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>503</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:20vh auto;padding:0 1.5rem;color:#222;background:#fafafa}@media(prefers-color-scheme:dark){body{color:#ddd;background:#111}}</style></head><body>${body}</body></html>`;
}

/** The host names that redirect to their www (or bare) twin; only pairs that are both site domains. */
export function canonicalPairs(
	domains: readonly string[],
	canonical: SiteRules['canonical']
): [string, string][] {
	if (canonical === 'none') return [];
	const set = new Set(domains);
	const out: [string, string][] = [];
	for (const d of domains) {
		if (d.startsWith('*.')) continue;
		if (canonical === 'www' && !d.startsWith('www.') && set.has(`www.${d}`))
			out.push([d, `www.${d}`]);
		if (canonical === 'apex' && d.startsWith('www.') && set.has(d.slice(4)))
			out.push([d, d.slice(4)]);
	}
	return out;
}

const redirect = (location: string, status: number): Route => ({
	handler: 'static_response',
	status_code: status,
	headers: { Location: [location] }
});

/** The rule routes that run before the site's own handlers, in order: headers, IP, maintenance, redirects, password. */
function ruleRoutes(rules: SiteRules): Route[] {
	const out: Route[] = [];
	if (rules.headers.length)
		out.push({
			handle: [
				{
					handler: 'headers',
					response: {
						set: Object.fromEntries(rules.headers.map((h) => [h.name, [h.value]]))
					}
				}
			]
		});
	if (rules.allow.length)
		out.push({
			match: [{ not: [{ client_ip: { ranges: rules.allow } }] }],
			handle: [{ handler: 'static_response', status_code: 403, body: 'Forbidden' }]
		});
	if (rules.maintenance.on)
		out.push({
			handle: [
				{
					handler: 'static_response',
					status_code: 503,
					headers: {
						'Content-Type': ['text/html; charset=utf-8'],
						'Retry-After': ['3600'],
						'Cache-Control': ['no-store']
					},
					body: maintenancePage(rules.maintenance.message)
				}
			]
		});
	for (const r of rules.redirects)
		out.push({ match: [{ path: [r.from] }], handle: [redirect(r.to, r.status)] });
	if (rules.auth)
		out.push({
			handle: [
				{
					handler: 'authentication',
					providers: {
						http_basic: {
							accounts: [{ username: rules.auth.user, password: rules.auth.hash }],
							hash: { algorithm: 'argon2id' },
							// Caddy remembers verified passwords, so a page with many files is not hashed per request
							hash_cache: {},
							realm: 'restricted'
						}
					}
				}
			]
		});
	return out;
}

function siteRoute(site: Site): Route {
	const own =
		site.kind === 'static'
			? staticHandlers(site.root ?? '/', site.spa)
			: site.upstream
				? [ENCODE, proxyHandler(site.upstream, { websocketFriendly: true })]
				: [{ handler: 'static_response', status_code: 503, headers: { 'Retry-After': ['10'] } }];
	const rules = site.rules ? ruleRoutes(site.rules) : [];
	const handle = rules.length
		? [{ handler: 'subroute', routes: [...rules, { handle: own }] }]
		: own;
	return { '@id': `site-${site.id}`, match: [{ host: site.domains }], handle, terminal: true };
}

/** www ↔ bare redirects of a site, as routes in front of it (the query string and path are kept). */
function canonicalRoutes(site: Site): Route[] {
	const pairs = canonicalPairs(site.domains, site.rules?.canonical ?? 'none');
	const scheme = site.tls === 'auto' ? 'https' : 'http';
	return pairs.map(([from, to]) => ({
		'@id': `site-${site.id}-canonical-${from}`,
		match: [{ host: [from] }],
		handle: [redirect(`${scheme}://${to}{http.request.uri}`, 301)],
		terminal: true
	}));
}

export function generateCaddyConfig(panel: PanelSite, sites: Site[]): Record<string, unknown> {
	const active = sites.filter((s) => s.enabled);
	const routes: Route[] = active.flatMap((s) => [...canonicalRoutes(s), siteRoute(s)]);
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
