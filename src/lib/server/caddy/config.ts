// Generates the whole Caddy JSON config from the panel's site list. Pure: no I/O, unit-tested.
// The agent loads it atomically (`caddy.config.load`) and persists it to /etc/caddy/atc.json.
import { GATE_PAGE, maintenancePage, UPSTREAM_ERROR_PAGE } from '#lib/server/caddy/pages.js';
import {
	limitRoute,
	holdsBack,
	needsFilter,
	SHIELD_ERRORS,
	SHIELD_LOGGERS,
	wafLog,
	wafRoute
} from '#lib/server/caddy/shield.js';
import type { PanelSite, Site, SiteRules } from '#lib/server/caddy/site-schema.js';
import { HIDDEN_PATTERNS } from '#lib/shared/site-hidden.js';
import { isIpv4 } from '#lib/shared/vpn-net.js';
import { GATE_PATH, isLocalAddress } from '#lib/sites.js';
import { PROXY_HEADER } from '../../../../server/client-address.mjs';
import { signSiteRule, SITE_AUTH_URI, SITE_RULE_HEADER } from '../../../../server/site-rule.mjs';

/** The second certificate authority; Caddy gets an account there by the address alone. */
export const ZEROSSL = 'https://acme.zerossl.com/v2/DV90';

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
	const literal = name === 'localhost' || isIpv4(name);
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
 * just closing came back as 502, a form post among them. Shorter than what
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
	/** The header a PHP app knows Caddy by, with the visitor's address in it. */
	front?: string;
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
					...(opts.front ? { [opts.front]: ['{http.vars.client_ip}'] } : {}),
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
						proxyHandler(p.upstream, { ...opts, front: p.front })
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

/** The request goes on with the first of these that is a file of the site. */
const tryFiles = (root: string, files: string[]): Route => ({
	match: [{ file: { root, try_files: files } }],
	handle: [{ handler: 'rewrite', uri: '{http.matchers.file.relative}' }]
});
const PATH = '{http.request.uri.path}';

function staticHandlers(root: string, spa: boolean): Route[] {
	const fileServer: Route = { handler: 'file_server', root };
	const routes: Route[] = spa
		? [tryFiles(root, [PATH, '/index.html']), { handle: [fileServer] }]
		: [
				// site builders write `about.html` and link to `/about`
				tryFiles(root, [PATH, `${PATH}.html`]),
				{ handle: [{ ...fileServer, pass_thru: true }] },
				// nothing there: the site's own page for that, with the status of one that is not there
				{
					match: [{ file: { root, try_files: ['/404.html'] } }],
					handle: [
						{ handler: 'rewrite', uri: '/404.html' },
						{ ...fileServer, status_code: 404 }
					]
				},
				{ handle: [NOT_FOUND] }
			];
	return [HIDDEN, ENCODE, { handler: 'subroute', routes }];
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

/** What a question to the panel needs of it. */
type PanelAsked = Pick<PanelSite, 'port' | 'socket' | 'proxyToken' | 'passwordKey'>;
/** The panel's socket: its port is free while it restarts, for any program that waits for it. */
const panelDial = (panel: PanelAsked): string =>
	panel.socket ? `unix/${panel.socket}` : `127.0.0.1:${panel.port}`;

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
function passwordRoute(id: string, auth: NonNullable<SiteRules['auth']>, panel: PanelAsked): Route {
	if (!panel.passwordKey) return { handle: [UNAVAILABLE] };
	return {
		handle: [
			{
				handler: 'reverse_proxy',
				upstreams: [{ dial: panelDial(panel) }],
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
	},
	...SHIELD_ERRORS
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
	const open = !rules.auth && !rules.gate && !rules.allow.length && !site.vpn;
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

/** `masks`: as in `wafLog`. */
type RuleContext = { id: string; panel: PanelAsked; masks: boolean; tls: boolean };

/** A character of a path as a browser may write it: as it is, or as its bytes in `%XX`. */
const pathChar = (c: string): string => {
	const coded = [...Buffer.from(c, 'utf8')]
		.map((b) => `%${b.toString(16).padStart(2, '0')}`)
		.join('');
	return `(?:${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|${coded})`;
};

/**
 * `/old/* /new/*`: what stands in place of the first star goes where the second one is, as the
 * visitor wrote it (a coded `?` or space stays coded), with the query behind it; an address that has
 * a query of its own keeps that one. Slashes at its front are left out: `//elsewhere.example` as an
 * answer would lead to another server. So are control characters and spaces there: a browser drops a
 * tab, and `/<tab>/elsewhere.example` led away.
 */
function redirectRoute(r: SiteRules['redirects'][number], name: string): Route {
	if (!r.from.endsWith('*') || !r.to.endsWith('*'))
		return { match: [{ path: [r.from] }], handle: [redirect(r.to, r.status)] };
	const front = [...r.from.slice(0, -1)].map(pathChar).join('');
	const away = '(?:[\\x00-\\x20/\\\\]|%[01][0-9a-f]|%20|%2f|%5c)*';
	const pattern = `(?i)^${front}${away}([^?]*)(\\?.*)?$`;
	const query = r.to.includes('?') ? '' : `{http.regexp.${name}.2}`;
	return {
		match: [{ path: [r.from], vars_regexp: { '{http.request.uri}': { name, pattern } } }],
		handle: [redirect(`${r.to.slice(0, -1)}{http.regexp.${name}.1}${query}`, r.status)]
	};
}

const GATE_COOKIE = 'atc_gate';
/**
 * A cookie and no password of the browser's own: that one goes with every request in the header
 * where many apps carry their own sign-in, and their pages would never have got past it. Whoever has
 * the link is let in, so it ends by itself: Caddy looks at the clock at every request.
 */
function gateRoutes(key: string, until: string | null, tls: boolean): Route[] {
	const end = until === null ? 0 : Math.floor(Date.parse(until) / 1000);
	const expression = `int({time.now.unix}) < ${end}`;
	const cookie = `${GATE_COOKIE}=${key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${tls ? '; Secure' : ''}`;
	const held = {
		header_regexp: { Cookie: { pattern: `(?:^|;\\s*)${GATE_COOKIE}=${key}(?:;|$)` } },
		expression
	};
	return [
		{
			match: [{ path: [GATE_PATH], query: { key: [key] }, expression }],
			handle: [
				{
					handler: 'static_response',
					status_code: 302,
					headers: { Location: ['/'], 'Set-Cookie': [cookie], 'Cache-Control': ['no-store'] }
				}
			]
		},
		{
			match: [{ not: [held] }],
			handle: [
				{
					handler: 'static_response',
					status_code: 403,
					headers: {
						'Content-Type': ['text/html; charset=utf-8'],
						'Cache-Control': ['no-store']
					},
					body: GATE_PAGE
				}
			]
		}
	];
}

/** The rule routes that run before the site's own handlers, in order: headers, IP, request limit, maintenance, redirects, password, firewall. */
function ruleRoutes(rules: SiteRules, { id, panel, masks, tls }: RuleContext): Route[] {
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
	if (rules.gate) out.push(...gateRoutes(rules.gate, rules.gateUntil, tls));
	// before anything that costs work: the password is asked of the panel
	out.push(...limitRoute(id, rules.limits));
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
	rules.redirects.forEach((r, i) => out.push(redirectRoute(r, `moved${i}`)));
	if (rules.auth) out.push(passwordRoute(id, rules.auth, panel));
	out.push(...wafRoute(rules.waf, masks));
	return out;
}

function siteRoute(
	site: Site,
	context: Omit<RuleContext, 'id' | 'tls'>,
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
				? [ENCODE, proxyHandler(site.upstream, { ...opts, front: site.front })]
				: [UNAVAILABLE];
	const rules = [
		...vpnRoutes(site.vpn),
		...(site.rules
			? ruleRoutes(site.rules, { id: site.id, tls: site.tls === 'auto', ...context })
			: []),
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
 * `*.example.com` written before the site of `blog.example.com` took all of its requests.
 * Whole names come first, wildcard names after them; a site with both gets a route
 * for each. A wildcard stands for one label, so two wildcards of different depth never meet.
 * A site that is switched off answers 503 under its names: without a route they fell through to
 * the panel, or to an empty 200.
 */
function siteRoutes(
	sites: readonly Site[],
	{ panel, masks }: { panel: PanelSite; masks: boolean },
	trusted: readonly string[]
): Route[] {
	const whole: Route[] = [];
	const wild: Route[] = [];
	for (const s of sites) {
		const names = { whole: s.domains.filter((d) => !isWild(d)), wild: s.domains.filter(isWild) };
		const https = s.enabled && s.tls === 'auto' && (s.rules?.https ?? true);
		if (s.enabled) whole.push(...canonicalRoutes(s));
		for (const kind of ['whole', 'wild'] as const) {
			const hosts = names[kind];
			if (hosts.length === 0) continue;
			// the names of one kind keep the plain id; a site with both has a second route. No id of a
			// site has a colon: with a dash, the site "shop" took the id of a site called "shop-wild"
			const id = kind === 'wild' && names.whole.length > 0 ? `site-${s.id}:wild` : `site-${s.id}`;
			const into = kind === 'whole' ? whole : wild;
			if (https) into.push(httpsRoute(`${id}:https`, hosts, trusted));
			into.push(siteRoute(s, { panel, masks }, hosts, id));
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

/** Names of a query part whose value lets somebody in: it is not written down. */
const SECRET_QUERY = [
	'access_token',
	'api_key',
	'apikey',
	'assertion',
	'auth',
	'client_secret',
	'code',
	'credential',
	'id_token',
	'invite',
	'jwt',
	'key',
	'otp',
	'passwd',
	'password',
	'pwd',
	'refresh_token',
	'reset_token',
	'secret',
	'session',
	'session_id',
	'sessionid',
	'sid',
	'sig',
	'signature',
	'state',
	'ticket',
	'token'
];
const HIDE_SECRETS = {
	filter: 'query',
	actions: SECRET_QUERY.map((parameter) => ({ type: 'replace', parameter, value: 'REDACTED' }))
};
/** For a site whose addresses carry secrets under names nobody can guess: the path alone. */
const NO_QUERY = { filter: 'regexp', regexp: '\\?.*$', value: '' };

/**
 * What of a request is written down. Its headers are left out: keys, cookies and the secret of a
 * push service (`X-Gitlab-Token`) are in them.
 */
const visitEncoder = (uri: Record<string, unknown> = HIDE_SECRETS) => ({
	format: 'filter',
	wrap: { format: 'json' },
	fields: {
		'request>headers': { filter: 'delete' },
		'request>tls': { filter: 'delete' },
		resp_headers: { filter: 'delete' },
		'request>uri': uri,
		// the page before is an address of this site as often as not, with its token in it
		referer: uri
	}
});

/**
 * Where Caddy writes. Without a `default` log of its own Caddy sends every record to stderr too:
 * each visitor request went to access.log and to the journal, and pushed the other units out of
 * the journal's share. Requests go to the file alone; the journal keeps the
 * rest (certificate errors are looked for there), with the admin API's line for every load of the
 * panel only from a warning on. A request that was cut is among the rest: its headers name
 * the panel's own token, a PHP app's secret and the keys of its callers, so they are left out here
 * too, and of the address the path alone is kept (one site may have asked for that, and this log is
 * of all of them).
 */
const CADDY_LOGS = {
	default: {
		exclude: ['http.log.access', 'admin.api', ...SHIELD_LOGGERS],
		encoder: visitEncoder(NO_QUERY)
	},
	admin: { level: 'WARN', include: ['admin.api'] },
	access: {
		writer: {
			output: 'file',
			filename: '/var/log/caddy/access.log',
			mode: '0600',
			roll_size_mb: 50,
			roll_keep: 5,
			roll_keep_days: 14
		},
		encoder: visitEncoder(),
		include: ['http.log.access']
	}
};

const logsVisits = (s: Site): boolean => s.rules?.log ?? true;

/**
 * A file per site for its visits, read by the agent (agent/src/ops/caddy-access.ts). Of the headers
 * only the browser and the page a visitor came from are written, added by `VISIT_NOTES`. Caddy turns
 * the files over by size; the agent does it by age, or a quiet site kept its visits for years
 * (agent/src/ops/caddy-log-age.ts). Thrown away after two weeks.
 */
function accessLogs(sites: readonly Site[], masks: boolean): Record<string, unknown> {
	const logged = sites.filter(logsVisits);
	const own = logged.map((s) => `site-${s.id}`);
	if (!sites.length) return CADDY_LOGS;
	return {
		...CADDY_LOGS,
		...(sites.some((s) => s.rules && s.rules.waf.mode !== 'off') ? { waf: wafLog(masks) } : {}),
		access: {
			...CADDY_LOGS.access,
			exclude: [NO_LOG, ...own].map((name) => `http.log.access.${name}`)
		},
		...Object.fromEntries(
			logged.map((s) => [
				`site-${s.id}`,
				{
					include: [`http.log.access.site-${s.id}`],
					writer: {
						output: 'file',
						filename: `/var/log/caddy/site-${s.id}.log`,
						mode: '0600',
						roll_size_mb: 10,
						roll_keep: 10,
						roll_keep_days: 14
					},
					encoder: visitEncoder(s.rules?.logQuery === false ? NO_QUERY : HIDE_SECRETS)
				}
			])
		)
	};
}

/** Beside every visit in the logs: a route of its own in front, so that each site has it. */
const VISIT_NOTES: Route = {
	'@id': 'visit-notes',
	handle: [
		{ handler: 'log_append', key: 'agent', value: '{http.request.header.User-Agent}' },
		{ handler: 'log_append', key: 'referer', value: '{http.request.header.Referer}' }
	]
};

/** The log of the sites that keep none: no file takes it. */
const NO_LOG = 'none';

/**
 * Which log the visits of a name go to. A site without one is given a name nobody writes down
 * rather than `skip_hosts`: a wildcard there would silence the site of a whole name under it too.
 */
const visitLoggers = (sites: readonly Site[]): Record<string, unknown> => ({
	default_logger_name: 'access',
	...(sites.length
		? {
				logger_names: Object.fromEntries(
					sites.flatMap((s) => s.domains.map((d) => [d, [logsVisits(s) ? `site-${s.id}` : NO_LOG]]))
				)
			}
		: {})
});

/** A certificate the panel keeps (a wildcard it got, one the owner uploaded), loaded from the files the agent wrote. */
export type LoadedCert = { certificate: string; key: string };

type CaddyExtras = {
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
	/** The Caddy that runs has the request limit and the firewall (shield.ts). */
	filter?: boolean;
	/** That build leaves the words of a visitor out of what the firewall writes. */
	masks?: boolean;
	/** One text each under a name of a mail domain. */
	mailWeb?: readonly { host: string; path: string; type: string; body: string }[];
};
/** The addresses whose connections must show a certificate, and the authorities that sign it. */
type Proven = { ranges: readonly string[]; cas: readonly string[] };

/** The panel's own routes: under its name, or for every name no site has. */
function panelRoutes(panel: PanelSite, ownTls: string | null, trusted: readonly string[]): Route[] {
	// No `encode` in front of the panel, on purpose (decided 2026-12-24): its script and style files
	// leave the panel compressed already, made so once at build time, and what is left are pages and
	// answers for a handful of signed-in people. Compressing those would cost the server CPU at every
	// request to save them little, and a compressed page that carries a secret beside something the
	// asker chose gives its length away (BREACH). The sites of the server are compressed: ENCODE.
	const proxy = proxyHandler(panelDial(panel), {
		websocketFriendly: true,
		proxyToken: panel.proxyToken
	});
	const guard = vpnRoutes(panel.vpn);
	const handle = guard.length
		? [{ handler: 'subroute', routes: [...guard, { handle: [proxy] }] }]
		: [proxy];
	if (!panel.domain)
		return [
			// over HTTPS without a domain: the sign-in travels over TLS only, so plain http has no page
			...(ownTls ? [httpsRoute('panel-https', [], trusted)] : []),
			{ '@id': 'panel', handle, terminal: true }
		];
	return [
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
		{ '@id': 'panel', match: [{ host: [panel.domain] }], handle, terminal: true }
	];
}

/** The mail server has no page: only the texts mail programs ask for under its names. */
function mailRoutes(
	names: readonly string[],
	mailWeb: NonNullable<CaddyExtras['mailWeb']>
): Route[] {
	if (!names.length) return [];
	return [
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
		{ '@id': 'mail', match: [{ host: names }], handle: [NOT_FOUND], terminal: true }
	];
}

/** The server that answers on the ports of the web, without its routes. */
function webServer(o: {
	anyTls: boolean;
	ownTls: string | null;
	prove: Proven | null;
	trusted: readonly string[];
	headers: readonly string[];
	sites: readonly Site[];
}): Record<string, unknown> {
	const { anyTls, ownTls, prove, trusted, headers } = o;
	const underscore = headers.filter((h) => h.includes('_'));
	const dotted = headers.filter((h) => h.includes('.'));
	return {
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
					// opens an address names none, so the panel was gone (tried on Caddy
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
		errors: { routes: ERROR_ROUTES },
		logs: visitLoggers(o.sites)
	};
}

/** The names Caddy orders no certificate for, and those it does not even serve over HTTPS. */
function automaticHttps(o: {
	panel: PanelSite;
	sites: Site[];
	mailNames: readonly string[];
	uploaded: (domain: string) => boolean;
	uploadedTrusted: (domain: string) => boolean;
}): Record<string, unknown> | null {
	const { panel, sites, mailNames, uploaded, uploadedTrusted } = o;
	const active = sites.filter((s) => s.enabled);
	const skip = [
		...(panel.domain && !panel.tls ? [panel.domain, ...(panel.twin ? [panel.twin] : [])] : []),
		...active.filter((s) => s.tls === 'none').flatMap((s) => s.domains),
		// a site that is off answers 503 and orders no certificate
		...sites.filter((s) => !s.enabled).flatMap((s) => s.domains)
	];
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
	if (!skip.length && !loadedNames.length && !orderAnyway) return null;
	return {
		...(orderAnyway ? { ignore_loaded_certificates: true } : {}),
		...(skip.length ? { skip } : {}),
		...(loadedNames.length ? { skip_certificates: loadedNames } : {})
	};
}

/** The certificates: the loaded ones, the one Caddy signs itself, and who is asked for the others. */
function tlsApp(
	loaded: readonly LoadedCert[],
	ownTls: string | null,
	email: string | undefined
): Record<string, unknown> | null {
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
	if (!loaded.length && !ownTls && !policies.length) return null;
	return {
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
}

/**
 * A site as a Caddy without the two handlers can serve it. What its owner put in front of it does
 * not go by itself: a site with a limit, or a firewall that refuses, is closed until they are back.
 */
const unshielded = (s: Site): Site => {
	if (!s.rules || !needsFilter(s.rules)) return s;
	if (holdsBack(s.rules)) return { ...s, closed: true };
	return { ...s, rules: { ...s.rules, waf: { mode: 'off', skip: [], open: [] } } };
};

export function generateCaddyConfig(
	panel: PanelSite,
	given: Site[],
	loaded: readonly LoadedCert[] = [],
	{
		trusted = [],
		proven = null,
		uploaded = () => false,
		uploadedTrusted = () => false,
		email,
		headers = [],
		mail,
		mailWeb = [],
		filter = false,
		masks = false
	}: CaddyExtras = {}
): Record<string, unknown> {
	const sites = filter ? given : given.map(unshielded);
	const active = sites.filter((s) => s.enabled);
	/** HTTPS without a domain: under the server's address, with a certificate Caddy signs itself. */
	const ownTls = !panel.domain && panel.tls && panel.address ? panel.address : null;
	const mailNames = mail ? [mail, ...mailWeb.map((w) => w.host)] : [];
	const prove = proven && proven.ranges.length > 0 && proven.cas.length > 0 ? proven : null;
	const anyTls =
		(panel.domain && panel.tls) ||
		ownTls !== null ||
		mail !== undefined ||
		active.some((s) => s.tls === 'auto');
	const own = panelRoutes(panel, ownTls, trusted);
	const routes: Route[] = [
		...(sites.some(logsVisits) ? [VISIT_NOTES] : []),
		// no certificate can be shown over plain HTTP: from those addresses it is sent to HTTPS before
		// any site, its address list or the panel sees it (a certificate order is answered by Caddy
		// ahead of every route, so a name behind Cloudflare still gets its certificate)
		...(prove
			? [
					{
						'@id': 'proven-plain',
						match: [{ remote_ip: { ranges: [...prove.ranges] }, protocol: 'http' }],
						handle: [redirect('https://{http.request.host}{http.request.uri}', 308)],
						terminal: true
					}
				]
			: []),
		...mailRoutes(mailNames, mailWeb),
		...(panel.domain ? own : []),
		...siteRoutes(sites, { panel, masks }, trusted),
		// a name no site and no panel has: said plainly, Caddy's own answer is an empty 200
		...(panel.domain ? [{ '@id': 'no-site', handle: [NOT_FOUND], terminal: true }] : own)
	];
	const automatic = automaticHttps({ panel, sites, mailNames, uploaded, uploadedTrusted });
	const server = {
		...webServer({ anyTls, ownTls, prove, trusted, headers, sites }),
		routes,
		...(automatic ? { automatic_https: automatic } : {})
	};
	const tls = tlsApp(loaded, ownTls, email);
	return {
		admin: { listen: CADDY_ADMIN_LISTEN },
		logging: { logs: accessLogs(sites, masks) },
		apps: {
			// After a load Caddy lets the old server finish what is open, without end by default: every
			// load waited for as long as one stream stayed open. After this time WebSockets are closed;
			// a transfer or an event stream goes on to its own end, with the old server behind it. That is
			// left so: it holds about a megabyte (100 sites, measured 2026-12-31), one at most for each
			// open stream, and ending them would cut the downloads and live pages of the apps.
			http: { grace_period: STREAM_CLOSE_DELAY, servers: { atc: server } },
			...(tls ? { tls } : {})
		}
	};
}
