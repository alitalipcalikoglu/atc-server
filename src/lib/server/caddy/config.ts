// Generates the whole Caddy JSON config from the panel's site list. Pure: no I/O, unit-tested.
// The agent loads it atomically (`caddy.config.load`) and persists it to /etc/caddy/atc.json.
import { escapeHtml } from '#lib/server/platform/html.js';
import { domainToASCII, domainToUnicode } from 'node:url';
import { DOMAIN } from '#lib/shared/domain.js';
import { z } from 'zod';
import { isIPv4, isLocalAddress } from '#lib/sites.js';
import { HIDDEN_PATTERNS } from '#lib/shared/site-hidden.js';
import { PROXY_HEADER } from '../../../../server/client-address.mjs';
import { SITE_AUTH_URI, SITE_RULE_HEADER, signSiteRule } from '../../../../server/site-rule.mjs';

/**
 * A name as it is kept and served: `çiçek.com` becomes `xn--iek-1lab.com`. A name with such
 * letters used to be refused as written, with nothing said about the form that would be taken
 * (audit 2026-12-23).
 */
export const asciiDomain = (name: string): string => domainToASCII(name.trim()).toLowerCase();
/** The same name as people read it; the name itself when it has no other form. */
export const readableDomain = (name: string): string => domainToUnicode(name) || name;

export const domainSchema = z
	.string()
	.max(253)
	.transform(asciiDomain)
	.pipe(z.string().min(1).max(253).regex(DOMAIN, 'invalid domain'));

/**
 * Access and redirect rules of a site (stored as JSON in `site.rules`). Values reach Caddy as
 * literal strings, so nothing in them may contain `{` or `}`: Caddy would expand a placeholder
 * there (`{env.*}`, `{file.*}`), and the server-side parsers refuse both characters.
 */
export const siteRulesSchema = z.object({
	/** www: example.com → www.example.com; apex: the other way; both names must be site domains. */
	canonical: z.enum(['none', 'www', 'apex']).default('none'),
	/** A site with automatic HTTPS sends plain-HTTP visitors to its HTTPS address. */
	https: z.boolean().default(true),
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
		.default([]),
	/** Paths another server answers: `to` is an upstream or `app:<id>`; `strip` leaves the path out. */
	paths: z
		.array(z.object({ path: z.string().max(512), to: z.string().max(300), strip: z.boolean() }))
		.max(50)
		.default([]),
	/** How long browsers and proxies keep an answer, by path; the first line that fits counts. */
	cache: z
		.array(z.object({ match: z.array(z.string().max(512)).min(1).max(20), seconds: z.number() }))
		.max(50)
		.default([]),
	/** After a deploy Cloudflare is told to forget what it keeps of the site's names. */
	purge: z.boolean().default(false)
});
export type SiteRules = z.infer<typeof siteRulesSchema>;
export const EMPTY_RULES: SiteRules = siteRulesSchema.parse({});

/** `host:port`; with `https://` in front the server behind it is asked over TLS. */
export const UPSTREAM = /^(https:\/\/)?[a-z0-9.-]+:\d{1,5}$/;

/** The second certificate authority; Caddy gets an account there by the address alone. */
export const ZEROSSL = 'https://acme.zerossl.com/v2/DV90';

/**
 * Whether `v` is a target somebody may type: the form above, with a port that exists. The one
 * check of the site form and of the path rules: `:0` and `:99999` passed the form and reached
 * visitors as a 502 (audit 2026-12-23). Stored rows are read with the pattern alone, so that one
 * old row does not stop the config of all sites.
 */
export function isUpstream(v: string): boolean {
	const port = Number(v.slice(v.lastIndexOf(':') + 1));
	return UPSTREAM.test(v) && port >= 1 && port <= 65_535;
}

export const siteSchema = z.object({
	id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
	domains: z.array(domainSchema).min(1).max(20),
	kind: z.enum(['static', 'proxy']),
	/** static: document root. */
	root: z.string().startsWith('/').optional(),
	/** proxy: host:port, usually 127.0.0.1:<port>; without one the site answers 503. */
	upstream: z.string().regex(UPSTREAM).optional(),
	/** `https://` upstreams: check their certificate; absent: by the address (local or not). */
	verify: z.boolean().optional(),
	tls: z.enum(['auto', 'none']).default('auto'),
	/** static: serve index.html for unknown paths (single-page apps). */
	spa: z.boolean().default(false),
	enabled: z.boolean().default(true),
	/** Its rules cannot be read: it answers 503 to everybody until they are set again. */
	closed: z.boolean().optional(),
	rules: siteRulesSchema.optional(),
	/** The path rules with their targets looked up; without an upstream the path answers 503. */
	paths: z
		.array(
			z.object({
				path: z.string(),
				strip: z.boolean(),
				upstream: z.string().regex(UPSTREAM).optional(),
				/** The app behind it is open to these VPN addresses only. */
				vpn: z.array(z.string()).optional()
			})
		)
		.optional(),
	/** Only through the VPN: the device addresses let in (empty = nobody); absent = public. */
	vpn: z.array(z.string()).nullable().optional(),
	/** The panel gets this site's certificate itself (DNS challenge); Caddy only serves it. */
	ownCert: z.boolean().optional()
});
export type Site = z.infer<typeof siteSchema>;

export type PanelSite = {
	domain: string | null;
	port: number;
	tls: boolean;
	/** Only through the VPN: the device addresses let in. */
	vpn?: string[] | null;
	/** Sent to the panel so it believes the forwarded address (server/client-address.mjs). */
	proxyToken?: string | null;
	/** Signs what Caddy sends when it asks for the password of a site (server/site-rule.mjs). */
	passwordKey?: string | null;
	/** The www (or bare) twin of the domain, sent on to it; null = only the domain answers. */
	twin?: string | null;
	/** Plain-HTTP visitors of the domain are sent to HTTPS (with `tls`); absent = yes. */
	https?: boolean;
	/**
	 * The address the panel is opened at when it has no domain. With `tls` Caddy serves HTTPS there
	 * with a certificate of its own authority: no public one is given for an address.
	 */
	address?: string | null;
};

/**
 * The first route of a VPN-only site: everyone but the listed VPN addresses gets 403. The peer
 * address is what counts (remote_ip), never a forwarded header.
 */
function vpnRoutes(vpn: readonly string[] | null | undefined): Route[] {
	if (vpn === null || vpn === undefined) return [];
	const deny = { handler: 'static_response', status_code: 403, body: 'Forbidden' };
	return vpn.length
		? [{ match: [{ not: [{ remote_ip: { ranges: vpn.map((a) => `${a}/32`) } }] }], handle: [deny] }]
		: [{ handle: [deny] }];
}

export const CADDY_ADMIN_LISTEN = 'unix//run/caddy/admin.sock|0600';
/** Keeps proxied WebSockets (the root terminal) open across config reloads. */
export const STREAM_CLOSE_DELAY = '10m';

type Route = Record<string, unknown>;

/** The name the visitor asked for: newer Caddy sends the upstream's address over TLS unless told. */
const ASKED = '{http.request.hostport}';

/**
 * How an `https://` upstream is asked. A name is asked under its own name (SNI and Host), which is
 * how a server tells its sites apart; an address under the name the visitor asked for. The
 * certificate is checked unless the site says not to; without a word from the site it is not
 * checked for a local address only, where no public certificate exists.
 */
function tlsUpstream(address: string, verify?: boolean): { transport: Route; host: string } {
	const name = address.slice(0, address.lastIndexOf(':'));
	const port = address.slice(address.lastIndexOf(':') + 1);
	const literal = name === 'localhost' || isIPv4(name);
	const skip = verify === undefined ? isLocalAddress(name) : !verify;
	return {
		transport: {
			protocol: 'http',
			tls: {
				...(literal ? {} : { server_name: name }),
				...(skip ? { insecure_skip_verify: true } : {})
			}
		},
		host: literal ? ASKED : port === '443' ? name : address
	};
}

/**
 * How long Caddy keeps an idle connection to a plain-HTTP target. Node closes its side after five
 * seconds and Caddy kept its own for two minutes: a request sent into a connection the target was
 * just closing came back as 502, a form post among them (audit 2026-12-23). Shorter than what
 * the common servers keep, so Caddy is always the one that closes.
 */
export const UPSTREAM_IDLE = '4s';
const PLAIN_TRANSPORT: Route = { protocol: 'http', keep_alive: { idle_timeout: UPSTREAM_IDLE } };
/** How long a request waits for a target on this server that takes no connection yet. */
export const START_WAIT = '5s';

type ProxyOpts = {
	websocketFriendly?: boolean;
	/** `https://` upstreams: the site's word on checking their certificate. */
	verify?: boolean;
	proxyToken?: string | null;
};

function proxyHandler(upstream: string, opts: ProxyOpts = {}): Route {
	const secure = upstream.startsWith('https://');
	const address = secure ? upstream.slice('https://'.length) : upstream;
	const tls = secure ? tlsUpstream(address, opts.verify) : null;
	const local = /^(localhost|127\.\d+\.\d+\.\d+):/.test(address);
	return {
		handler: 'reverse_proxy',
		upstreams: [{ dial: address }],
		transport: tls ? tls.transport : PLAIN_TRANSPORT,
		// A target on this server that does not take the connection is starting (a deploy, a
		// restart, an update of the panel): the request waits for it instead of answering 502. No
		// connection means nothing of the request reached the target, so a POST waits as safely.
		...(local ? { load_balancing: { try_duration: START_WAIT, try_interval: '250ms' } } : {}),
		...(opts.websocketFriendly ? { stream_close_delay: STREAM_CLOSE_DELAY } : {}),
		headers: {
			request: {
				// `set` replaces whatever the visitor sent under these names
				set: {
					...(tls ? { Host: [tls.host] } : {}),
					// the visitor alone, found through the trusted proxies (see trusted_proxies), the
					// connecting address otherwise; a sent header never counts. The scheme is left to
					// Caddy: it keeps a trusted proxy's word and replaces any other
					'X-Forwarded-For': ['{http.vars.client_ip}'],
					...(opts.proxyToken ? { [PROXY_HEADER]: [opts.proxyToken] } : {})
				}
			}
		}
	};
}

/** Paths another server answers; the longest first, so `/api/v2` wins over `/api`. */
function pathRoutes(paths: NonNullable<Site['paths']>, opts: ProxyOpts): Route[] {
	return [...paths]
		.sort((a, b) => b.path.length - a.path.length)
		.map((p) => {
			const own: Route[] = p.upstream
				? [
						...(p.strip ? [{ handler: 'rewrite', strip_path_prefix: p.path }] : []),
						ENCODE,
						proxyHandler(p.upstream, opts)
					]
				: [UNAVAILABLE];
			const guard = vpnRoutes(p.vpn);
			return {
				match: [{ path: [p.path, `${p.path}/*`] }],
				handle: guard.length ? [{ handler: 'subroute', routes: [...guard, { handle: own }] }] : own,
				terminal: true
			};
		});
}

const UNAVAILABLE: Route = {
	handler: 'static_response',
	status_code: 503,
	headers: { 'Retry-After': ['10'] }
};
const NOT_FOUND: Route = { handler: 'static_response', status_code: 404 };
const ENCODE: Route = {
	handler: 'encode',
	encodings: { gzip: {}, zstd: {} },
	prefer: ['zstd', 'gzip']
};
/**
 * Never served from a static site: names with a dot in front (site-hidden.ts). Asked of the path of
 * the request, before anything looks at a file: the file server's own `hide` goes by the names of
 * the whole path on the disk, the folder of the site included.
 */
const HIDDEN: Route = {
	handler: 'subroute',
	routes: [
		{
			match: [
				{ path_regexp: { pattern: HIDDEN_PATTERNS.below } },
				{
					path_regexp: { pattern: HIDDEN_PATTERNS.top },
					not: [{ path_regexp: { pattern: HIDDEN_PATTERNS.wellKnown } }]
				}
			],
			handle: [{ handler: 'static_response', status_code: 404 }]
		}
	]
};

function staticHandlers(root: string, spa: boolean): Route[] {
	const fileServer: Route = { handler: 'file_server', root };
	if (!spa) return [HIDDEN, ENCODE, fileServer];
	// try_files {path} /index.html
	return [
		HIDDEN,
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

/** Escaped for the page and for Caddy, which fills in what stands in braces. */
const escapeForCaddy = (s: string): string =>
	escapeHtml(s).replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');

/**
 * The page visitors see while a site is in maintenance: one self-contained full-screen page (no
 * fonts, scripts or images from elsewhere) in Turkish and English. The owner's text, escaped,
 * replaces the default lines; `{http.request.host}` is filled in by Caddy with the site's name.
 */
export function maintenancePage(message: string): string {
	const own = message.trim();
	const lines = (text: string) =>
		escapeForCaddy(text)
			.split(/\r?\n/)
			.filter((l) => l.trim())
			.map((l) => `<p>${l}</p>`)
			.join('');
	const body = own
		? `<div class="msg">${lines(own)}</div>`
		: '<p lang="tr">Sitemizde planlı bakım çalışması yapıyoruz. Kısa süre içinde yeniden yayında olacağız; anlayışınız için teşekkür ederiz.</p>' +
			'<p lang="en" class="en">We are carrying out scheduled maintenance. We will be back online shortly; thank you for your patience.</p>';
	return (
		'<!doctype html><html lang="tr"><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width,initial-scale=1">' +
		'<meta name="robots" content="noindex"><title>Bakımdayız · Under maintenance</title><style>' +
		':root{color-scheme:dark;--fg:#eef2f7;--muted:#9aa6b5;--accent:#5eead4;--accent2:#818cf8}' +
		'*{box-sizing:border-box}html,body{height:100%;margin:0}' +
		'body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);' +
		'background:#0b1020;display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;overflow:hidden;position:relative}' +
		'.glow{position:fixed;width:42rem;height:42rem;border-radius:50%;filter:blur(90px);opacity:.35;pointer-events:none;animation:drift 18s ease-in-out infinite alternate}' +
		'.g1{background:var(--accent);top:-18rem;left:-12rem}.g2{background:var(--accent2);bottom:-20rem;right:-12rem;animation-delay:-9s}' +
		'@keyframes drift{to{transform:translate(4rem,3rem) scale(1.1)}}' +
		'main{position:relative;max-width:38rem;width:100%;text-align:center}' +
		'.icon{width:5.5rem;height:5.5rem;margin:0 auto 2rem;border-radius:1.5rem;display:grid;place-items:center;' +
		'background:linear-gradient(135deg,rgba(94,234,212,.18),rgba(129,140,248,.18));border:1px solid rgba(255,255,255,.12)}' +
		'.icon svg{width:2.75rem;height:2.75rem;stroke:var(--accent);animation:spin 6s linear infinite}' +
		'@keyframes spin{to{transform:rotate(360deg)}}' +
		'.badge{display:inline-block;font-size:.8rem;letter-spacing:.08em;color:var(--muted);' +
		'border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:.25rem .85rem;margin-bottom:1.25rem}' +
		'h1{font-size:clamp(2rem,6vw,3.25rem);line-height:1.15;margin:0;font-weight:700;letter-spacing:-.02em;' +
		'background:linear-gradient(90deg,var(--fg),var(--accent));-webkit-background-clip:text;background-clip:text;color:transparent}' +
		'h2{font-size:clamp(1.1rem,3vw,1.4rem);font-weight:500;color:var(--muted);margin:.5rem 0 2rem}' +
		'p{margin:0 0 1rem;font-size:1.05rem}.en{color:var(--muted)}' +
		'.msg{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);border-radius:1rem;padding:1.25rem 1.5rem;text-align:left}' +
		'.msg p:last-child{margin:0}' +
		'.bar{height:4px;width:12rem;margin:2.5rem auto 1.25rem;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}' +
		'.bar i{display:block;height:100%;width:40%;border-radius:inherit;background:linear-gradient(90deg,var(--accent),var(--accent2));animation:load 2.4s ease-in-out infinite}' +
		'@keyframes load{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}' +
		'footer{font-size:.85rem;color:var(--muted)}' +
		'@media(prefers-reduced-motion:reduce){*{animation:none!important}}' +
		'</style></head><body><div class="glow g1"></div><div class="glow g2"></div><main>' +
		'<div class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
		'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></div>' +
		// written in capitals: text-transform under lang="tr" turns the i of MAINTENANCE into İ
		'<div class="badge">BAKIM · <span lang="en">MAINTENANCE</span></div>' +
		'<h1>Kısa bir aradayız</h1><h2 lang="en">We&#39;ll be right back</h2>' +
		body +
		'<div class="bar" aria-hidden="true"><i></i></div>' +
		'<footer>{http.request.host}</footer></main></body></html>'
	);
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

/** How long Caddy goes on asking a panel that does not answer: longer than a stopping panel waits
 * for its last answers (`SHUTDOWN_MS` in server/index.mjs) and the start after it. */
const PASSWORD_TRY = '15s';

/**
 * The password of a site is checked by the panel (site-password.ts): Caddy asks it before anything
 * of the site is served, and goes on only after a 2xx; any other answer is the visitor's. The
 * question carries nothing of the visitor but the name and password and the address: no cookie of
 * the site, no query, no body, and no `Upgrade`, which the panel would take for a terminal. A site
 * whose password nobody can check is closed, never open.
 */
function passwordRoute(
	id: string,
	auth: NonNullable<SiteRules['auth']>,
	panel: Pick<PanelSite, 'port' | 'proxyToken' | 'passwordKey'>
): Route {
	if (!panel.passwordKey) return { handle: [UNAVAILABLE] };
	return {
		handle: [
			{
				handler: 'reverse_proxy',
				upstreams: [{ dial: `127.0.0.1:${panel.port}` }],
				// GET: the body stays with the request, for the site
				rewrite: { method: 'GET', uri: SITE_AUTH_URI },
				headers: {
					request: {
						delete: ['*'],
						set: {
							Authorization: ['{http.request.header.Authorization}'],
							'X-Forwarded-For': ['{http.vars.client_ip}'],
							...(panel.proxyToken ? { [PROXY_HEADER]: [panel.proxyToken] } : {}),
							[SITE_RULE_HEADER]: [
								signSiteRule({ site: id, user: auth.user, hash: auth.hash }, panel.passwordKey)
							]
						}
					}
				},
				load_balancing: { try_duration: PASSWORD_TRY, try_interval: '250ms' },
				transport: { protocol: 'http', dial_timeout: '2s', response_header_timeout: '20s' },
				handle_response: [{ match: { status_code: [2] }, routes: [] }]
			}
		]
	};
}

/**
 * The header lines of a site by name: lines with one name become one header with several values
 * (`Link`, `Set-Cookie`), in the order written. Names differ in nothing but case are one name;
 * the first spelling is kept. The last line used to win and the others were lost unsaid.
 */
export function headerValues(
	lines: readonly { name: string; value: string }[]
): Record<string, string[]> {
	const byName = new Map<string, { name: string; values: string[] }>();
	for (const h of lines) {
		const key = h.name.toLowerCase();
		const known = byName.get(key);
		if (known) known.values.push(h.value);
		else byName.set(key, { name: h.name, values: [h.value] });
	}
	return Object.fromEntries([...byName.values()].map((h) => [h.name, h.values]));
}

/**
 * What a visitor sees when the server behind a site does not answer (502, 503, 504): a short page
 * in Turkish and English instead of an empty answer. Self-contained, as the maintenance page is.
 */
export const UPSTREAM_ERROR_PAGE =
	'<!doctype html><html lang="tr"><head><meta charset="utf-8">' +
	'<meta name="viewport" content="width=device-width,initial-scale=1">' +
	'<meta name="robots" content="noindex"><title>Şu anda ulaşılamıyor · Temporarily unavailable</title><style>' +
	':root{color-scheme:dark}html,body{height:100%;margin:0}' +
	'body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#eef2f7;background:#0b1020;' +
	'display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;text-align:center}' +
	'main{max-width:34rem}h1{font-size:clamp(1.6rem,5vw,2.4rem);line-height:1.2;margin:0 0 1rem}' +
	'p{margin:0 0 .75rem}.en{color:#9aa6b5}' +
	'</style></head><body><main><h1>Site şu anda yanıt vermiyor</h1>' +
	'<p>Sunucu kısa süreliğine ulaşılamaz durumda. Lütfen biraz sonra yeniden deneyin.</p>' +
	'<p lang="en" class="en">The server behind this site does not answer right now. Please try again in a moment.</p>' +
	'</main></body></html>';
const ERROR_ROUTES: Route[] = [
	{
		match: [{ expression: '{http.error.status_code} in [502, 503, 504]' }],
		handle: [
			{
				handler: 'static_response',
				status_code: '{http.error.status_code}',
				headers: {
					'Content-Type': ['text/html; charset=utf-8'],
					'Retry-After': ['10'],
					'Cache-Control': ['no-store']
				},
				body: UPSTREAM_ERROR_PAGE
			}
		]
	}
];

/** A year: files whose name changes with their content; browsers do not even ask again. */
const YEAR = 31_536_000;

/** The `Cache-Control` of a cache rule: 0 asks every time, below 0 keeps nothing. */
export function cacheControl(seconds: number, shared: boolean): string {
	if (seconds < 0) return 'no-store';
	if (seconds === 0) return 'no-cache';
	const who = shared ? 'public' : 'private';
	return `${who}, max-age=${seconds}${seconds >= YEAR ? ', immutable' : ''}`;
}

/**
 * The cache rules: of the lines that fit a path only the first counts (`group`). They speak for
 * answers that say nothing themselves: an app that sets `Cache-Control`, or gives a cookie, knows
 * better, and an error is never kept. A site not open to everybody is kept by browsers only, never
 * by a shared cache; so is what an app answers to somebody it may know (a cookie, a sign-in), which
 * can be that visitor's own page. A single-page app answers a file that is gone with its index.html: only files
 * that are there are kept, or a browser would hold that page in place of a script for a year.
 */
function cacheRoutes(site: Site): Route[] {
	const rules = site.rules;
	if (!rules) return [];
	const open = !rules.auth && !rules.allow.length && !site.vpn;
	const files = site.kind === 'static' && !site.paths?.length;
	const real = site.kind === 'static' && site.spa;
	const known = [{ header: { Cookie: ['*'] } }, { header: { Authorization: ['*'] } }];
	return rules.cache.flatMap((c): Route[] => {
		const match = {
			path: c.match,
			...(real && c.seconds > 0
				? { file: { root: site.root ?? '/', try_files: ['{http.request.uri.path}'] } }
				: {})
		};
		const route = (matches: Route[], shared: boolean): Route => ({
			group: 'cache',
			match: matches,
			handle: [
				{
					handler: 'headers',
					response: {
						require: {
							status_code: [2, 304],
							headers: { 'Cache-Control': null, 'Set-Cookie': null }
						},
						set: { 'Cache-Control': [cacheControl(c.seconds, shared)] }
					}
				}
			]
		});
		return [
			...(open && !files && c.seconds > 0
				? [
						route(
							known.map((k) => ({ ...match, ...k })),
							false
						)
					]
				: []),
			route([match], open)
		];
	});
}

type RuleContext = { id: string; panel: Pick<PanelSite, 'port' | 'proxyToken' | 'passwordKey'> };

/** The rule routes that run before the site's own handlers, in order: headers, IP, maintenance, redirects, password. */
function ruleRoutes(rules: SiteRules, { id, panel }: RuleContext): Route[] {
	const out: Route[] = [];
	if (rules.headers.length)
		out.push({
			handle: [
				{
					handler: 'headers',
					response: {
						// when the answer is written: the rule replaces a header of the same name the
						// app sends, it used to be added beside it as a second value
						deferred: true,
						set: headerValues(rules.headers)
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
	if (rules.auth) out.push(passwordRoute(id, rules.auth, panel));
	return out;
}

function siteRoute(
	site: Site,
	panel: RuleContext['panel'],
	hosts: readonly string[] = site.domains,
	id = `site-${site.id}`
): Route {
	// nothing of it is served: what kept visitors out is not known (see readSiteRules); or its
	// owner took it offline, and its names must not fall through to another route
	if (site.closed || !site.enabled)
		return {
			'@id': id,
			match: [{ host: [...hosts] }],
			handle: [UNAVAILABLE],
			terminal: true
		};
	const opts: ProxyOpts = {
		websocketFriendly: true,
		...(site.verify === undefined ? {} : { verify: site.verify })
	};
	const own =
		site.kind === 'static'
			? staticHandlers(site.root ?? '/', site.spa)
			: site.upstream
				? [ENCODE, proxyHandler(site.upstream, opts)]
				: [UNAVAILABLE];
	const rules = [
		...vpnRoutes(site.vpn),
		...(site.rules ? ruleRoutes(site.rules, { id: site.id, panel }) : []),
		...cacheRoutes(site),
		...pathRoutes(site.paths ?? [], opts)
	];
	const handle = rules.length
		? [{ handler: 'subroute', routes: [...rules, { handle: own }] }]
		: own;
	return { '@id': id, match: [{ host: [...hosts] }], handle, terminal: true };
}

const isWild = (domain: string): boolean => domain.startsWith('*.');

/**
 * The routes of every site, in the order Caddy must try them. Caddy takes the first route whose
 * hosts match and does not look for the closest name as a Caddyfile does: a site with
 * `*.example.com` written before the site of `blog.example.com` took all of its requests (audit
 * 2026-12-23). Whole names come first, wildcard names after them; a site with both gets a route
 * for each. A wildcard stands for one label, so two wildcards of different depth never meet.
 * A site that is switched off answers 503 under its names: without a route they fell through to
 * the panel, or to an empty 200.
 */
function siteRoutes(sites: readonly Site[], panel: PanelSite, trusted: readonly string[]): Route[] {
	const whole: Route[] = [];
	const wild: Route[] = [];
	for (const s of sites) {
		const names = { whole: s.domains.filter((d) => !isWild(d)), wild: s.domains.filter(isWild) };
		const https = s.enabled && s.tls === 'auto' && (s.rules?.https ?? true);
		if (s.enabled) whole.push(...canonicalRoutes(s));
		for (const kind of ['whole', 'wild'] as const) {
			const hosts = names[kind];
			if (hosts.length === 0) continue;
			// the names of one kind keep the plain id; a site with both has a second route
			const id = kind === 'wild' && names.whole.length > 0 ? `site-${s.id}-wild` : `site-${s.id}`;
			const into = kind === 'whole' ? whole : wild;
			if (https) into.push(httpsRoute(`${id}-https`, hosts, trusted));
			into.push(siteRoute(s, panel, hosts, id));
		}
	}
	return [...whole, ...wild];
}

/**
 * Plain HTTP to HTTPS for these names. One server listens on both ports, so Caddy adds no such
 * redirect itself; its certificate challenges are answered before any route. A request a proxy
 * in front already took over HTTPS (Cloudflare's "Flexible" mode) says so and is let through,
 * or it would come back for ever; a visitor who sends that header only skips their own redirect.
 */
export function httpsRoute(
	id: string,
	hosts: readonly string[],
	trusted: readonly string[] = []
): Route {
	return {
		'@id': id,
		match: [
			{
				// no host: whatever no other route took (the panel without a domain)
				...(hosts.length ? { host: [...hosts] } : {}),
				protocol: 'http',
				// a proxy in front that took HTTPS says so; only one of the trusted proxies is believed, a
				// visitor who sends the header himself is sent to HTTPS like any other
				...(trusted.length
					? {
							not: [
								{
									header: { 'X-Forwarded-Proto': ['https'] },
									remote_ip: { ranges: [...trusted] }
								}
							]
						}
					: {})
			}
		],
		handle: [redirect('https://{http.request.host}{http.request.uri}', 308)],
		terminal: true
	};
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

/**
 * Where Caddy writes. Without a `default` log of its own Caddy sends every record to stderr too:
 * each visitor request went to access.log and to the journal, and pushed the other units out of
 * the journal's share (audit 2026-12-23). Requests go to the file alone; the journal keeps the
 * rest (certificate errors are looked for there), with the admin API's line for every load of the
 * panel only from a warning on.
 */
export const CADDY_LOGGING = {
	logs: {
		default: { exclude: ['http.log.access', 'admin.api'] },
		admin: { level: 'WARN', include: ['admin.api'] },
		access: {
			writer: {
				output: 'file',
				filename: '/var/log/caddy/access.log',
				roll_size_mb: 50,
				roll_keep: 5
			},
			encoder: { format: 'json' },
			include: ['http.log.access']
		}
	}
};

/** A certificate the panel keeps (a wildcard it got, one the owner uploaded), loaded from the files the agent wrote. */
export type LoadedCert = { certificate: string; key: string };

export function generateCaddyConfig(
	panel: PanelSite,
	sites: Site[],
	loaded: readonly LoadedCert[] = [],
	{
		trusted = [],
		proven = null,
		uploaded = () => false,
		uploadedTrusted = () => false,
		email,
		headers = [],
		mail,
		mailWeb = []
	}: {
		/** Addresses of the proxies in front of this server. */
		trusted?: readonly string[];
		/**
		 * Addresses whose connections must show a certificate one of these authorities signed
		 * (base64 DER): Cloudflare's, with its "Authenticated Origin Pulls".
		 */
		proven?: { ranges: readonly string[]; cas: readonly string[] } | null;
		/** Whether one of the loaded certificates is the owner's for this name. */
		uploaded?: (domain: string) => boolean;
		/** The same, of those everybody accepts: the only ones that will do for the mail server. */
		uploadedTrusted?: (domain: string) => boolean;
		/** The address given to the certificate authorities. */
		email?: string;
		/** Request header names with `_` or `.` that are passed on. */
		headers?: readonly string[];
		/** The mail server's name: it has no page, Caddy keeps its certificate. */
		mail?: string;
		/** One text each under a name of a mail domain. */
		mailWeb?: readonly { host: string; path: string; type: string; body: string }[];
	} = {}
): Record<string, unknown> {
	const active = sites.filter((s) => s.enabled);
	/** HTTPS without a domain: under the server's address, with a certificate Caddy signs itself. */
	const ownTls = !panel.domain && panel.tls && panel.address ? panel.address : null;
	const routes: Route[] = siteRoutes(sites, panel, trusted);
	const panelUpstream = `127.0.0.1:${panel.port}`;
	// No `encode` in front of the panel, on purpose (decided 2026-12-24): its script and style files
	// leave the panel compressed already, made so once at build time, and what is left are pages and
	// answers for a handful of signed-in people. Compressing those would cost the server CPU at every
	// request to save them little, and a compressed page that carries a secret beside something the
	// asker chose gives its length away (BREACH). The sites of the server are compressed: ENCODE.
	const panelHandle = (): Route[] => {
		const proxy = proxyHandler(panelUpstream, {
			websocketFriendly: true,
			proxyToken: panel.proxyToken
		});
		const guard = vpnRoutes(panel.vpn);
		return guard.length
			? [{ handler: 'subroute', routes: [...guard, { handle: [proxy] }] }]
			: [proxy];
	};
	if (panel.domain)
		routes.unshift(
			...(panel.twin
				? [
						{
							'@id': 'panel-twin',
							match: [{ host: [panel.twin] }],
							handle: [
								redirect(`${panel.tls ? 'https' : 'http'}://${panel.domain}{http.request.uri}`, 301)
							],
							terminal: true
						}
					]
				: []),
			...(panel.tls && (panel.https ?? true)
				? [httpsRoute('panel-https', [panel.domain], trusted)]
				: []),
			{
				'@id': 'panel',
				match: [{ host: [panel.domain] }],
				handle: panelHandle(),
				terminal: true
			}
		);
	else
		routes.push(
			// over HTTPS without a domain: the sign-in travels over TLS only, so plain http has no page
			...(ownTls ? [httpsRoute('panel-https', [], trusted)] : []),
			{
				'@id': 'panel',
				handle: panelHandle(),
				terminal: true
			}
		);

	const mailNames = mail ? [mail, ...mailWeb.map((w) => w.host)] : [];
	if (mail)
		routes.unshift(
			...mailWeb.map((w) => ({
				'@id': `mail-${w.host}`,
				match: [{ host: [w.host], path: [w.path] }],
				handle: [
					{
						handler: 'static_response',
						status_code: 200,
						headers: { 'Content-Type': [w.type] },
						body: w.body
					}
				],
				terminal: true
			})),
			{ '@id': 'mail', match: [{ host: mailNames }], handle: [NOT_FOUND], terminal: true }
		);

	const prove = proven && proven.ranges.length > 0 && proven.cas.length > 0 ? proven : null;
	// no certificate can be shown over plain HTTP: from those addresses it is sent to HTTPS before
	// any site, its address list or the panel sees it (a certificate order is answered by Caddy
	// ahead of every route, so a name behind Cloudflare still gets its certificate)
	if (prove)
		routes.unshift({
			'@id': 'proven-plain',
			match: [{ remote_ip: { ranges: [...prove.ranges] }, protocol: 'http' }],
			handle: [redirect('https://{http.request.host}{http.request.uri}', 308)],
			terminal: true
		});

	const anyTls =
		(panel.domain && panel.tls) ||
		ownTls !== null ||
		mail !== undefined ||
		active.some((s) => s.tls === 'auto');
	const skip = [
		...(panel.domain && !panel.tls ? [panel.domain, ...(panel.twin ? [panel.twin] : [])] : []),
		...active.filter((s) => s.tls === 'none').flatMap((s) => s.domains),
		// a site that is off answers 503 and orders no certificate
		...sites.filter((s) => !s.enabled).flatMap((s) => s.domains)
	];
	// a name no site and no panel has: said plainly, Caddy's own answer is an empty 200
	if (panel.domain) routes.push({ '@id': 'no-site', handle: [NOT_FOUND], terminal: true });
	const underscore = headers.filter((h) => h.includes('_'));
	const dotted = headers.filter((h) => h.includes('.'));
	const server: Record<string, unknown> = {
		listen: anyTls ? [':80', ':443'] : [':80'],
		// behind Cloudflare's proxy or a load balancer the connecting address is the proxy's; the
		// visitor's is the last one the proxies added to X-Forwarded-For (rate limits, audit, allow
		// lists). Strict: the chain is read from the end, so what a visitor wrote in front of it is
		// never taken for the truth, also not a CF-Connecting-IP passed on by another proxy
		...(trusted.length
			? {
					trusted_proxies: { source: 'static', ranges: trusted },
					client_ip_headers: ['X-Forwarded-For'],
					trusted_proxies_strict: 1
				}
			: {}),
		// a connection from those addresses that shows no certificate of the authorities ends in the
		// handshake; every other connection goes on as it always did
		...(prove || ownTls
			? {
					// Caddy turns this on by itself beside a client certificate, and then answers 421
					// to every request whose host is not the name of the handshake: a browser that
					// opens an address names none, so the panel was gone (review, tried on Caddy
					// 2.11.9). The certificate is asked for by address, never by name, so a name of
					// the handshake that differs from the host gets around nothing
					...(prove ? { strict_sni_host: false } : {}),
					tls_connection_policies: [
						...(prove
							? [
									{
										match: { remote_ip: { ranges: [...prove.ranges] } },
										client_authentication: {
											ca: { provider: 'inline', trusted_ca_certs: [...prove.cas] },
											mode: 'require_and_verify'
										}
									}
								]
							: []),
						// a browser names no host when it opens an address: the panel's certificate then,
						// whichever address of the server the connection came to
						ownTls ? { default_sni: ownTls } : {}
					]
				}
			: {}),
		// HTTP/3 runs over UDP 443, which the firewall the panel sets up keeps closed: announcing it
		// made browsers try and fall back
		protocols: ['h1', 'h2'],
		// Caddy drops a request header with `_` (since 2.11.4) or `.` (2.11.6) in its name unless
		// it is named here; an app that reads such a header got nothing, and nobody was told
		...(underscore.length ? { expected_underscore_headers: underscore } : {}),
		...(dotted.length ? { expected_dot_headers: dotted } : {}),
		routes,
		errors: { routes: ERROR_ROUTES },
		logs: { default_logger_name: 'access' }
	};
	// a wildcard name needs the DNS challenge, which Caddy cannot do here: the panel gets its
	// certificate (loaded below), as it does one the owner uploaded; Caddy serves it over HTTPS but
	// never orders one itself
	const loadedNames = [
		...new Set([
			...(panel.domain && panel.tls && uploaded(panel.domain) ? [panel.domain] : []),
			...mailNames.filter(uploadedTrusted),
			...active
				.filter((s) => s.tls === 'auto')
				.flatMap((s) => s.domains.filter((d) => d.startsWith('*.') || s.ownCert || uploaded(d)))
		])
	];
	// a certificate of the owner's that only a proxy or a company accepts is no reason not to order
	// one for the mail server; Caddy orders none for a name a loaded one covers unless told to
	const orderAnyway = mailNames.some((d) => uploaded(d) && !uploadedTrusted(d));
	if (skip.length || loadedNames.length || orderAnyway)
		server.automatic_https = {
			...(orderAnyway ? { ignore_loaded_certificates: true } : {}),
			...(skip.length ? { skip } : {}),
			...(loadedNames.length ? { skip_certificates: loadedNames } : {})
		};
	const apps: Record<string, unknown> = {
		// After a load Caddy lets the old server finish what is open, without end by default: every
		// load left a server behind for as long as one stream stayed open. Streams get the time
		// proxied WebSockets are given; a download or upload longer than that is cut by a load.
		http: { grace_period: STREAM_CLOSE_DELAY, servers: { atc: server } }
	};
	// Without an address Caddy asks Let's Encrypt alone; with one, a second authority stands in
	// when the first refuses or is away, and both can write before a certificate ends. The policy
	// without subjects is the one for every name no other policy takes.
	const policies = [
		...(ownTls ? [{ subjects: [ownTls], issuers: [{ module: 'internal' }] }] : []),
		...(email
			? [
					{
						issuers: [
							{ module: 'acme', email },
							{ module: 'acme', ca: ZEROSSL, email }
						]
					}
				]
			: [])
	];
	if (loaded.length || ownTls || policies.length)
		apps.tls = {
			...(loaded.length || ownTls
				? {
						certificates: {
							...(loaded.length
								? { load_files: loaded.map((c) => ({ certificate: c.certificate, key: c.key })) }
								: {}),
							...(ownTls ? { automate: [ownTls] } : {})
						}
					}
				: {}),
			...(policies.length ? { automation: { policies } } : {})
		};
	return {
		admin: { listen: CADDY_ADMIN_LISTEN },
		logging: CADDY_LOGGING,
		apps
	};
}
