// The request limit and the web application firewall of a site as Caddy handlers. Both live in the
// panel's own build of Caddy (src/lib/shared/caddy-filter.ts); the packaged one refuses a config that
// names them, so config.ts asks for these routes only while that build runs.
import { BLOCKED_PAGE, TOO_MANY_PAGE } from '#lib/server/caddy/pages.js';
import type { SiteRules } from '#lib/server/caddy/site-schema.js';

type Route = Record<string, unknown>;

/** Whether these rules need the panel's own build of Caddy. */
export const needsFilter = (rules: Pick<SiteRules, 'limits' | 'waf'> | null | undefined): boolean =>
	Boolean(rules && (rules.limits.length || rules.waf.mode !== 'off'));

/**
 * Whether these rules keep something out: a site with such rules is not served without them. A
 * firewall that only watches keeps nothing out.
 */
export const holdsBack = (rules: Pick<SiteRules, 'limits' | 'waf'> | null | undefined): boolean =>
	Boolean(rules && (rules.limits.length || rules.waf.mode === 'block'));

/**
 * One zone a line: every line that fits a request counts it. The visitor's address is the one the
 * trusted proxies vouch for; an IPv6 visitor has a whole /64 to choose from and counts as one.
 */
export function limitRoute(id: string, limits: SiteRules['limits']): Route[] {
	if (!limits.length) return [];
	return [
		{
			handle: [
				{
					handler: 'rate_limit',
					rate_limits: Object.fromEntries(
						limits.map((l, i) => [
							`${id}-${i}`,
							{
								...(l.path === '*' ? {} : { match: [{ path: [l.path] }] }),
								key: '{http.vars.client_ip}',
								window: `${l.seconds}s`,
								max_events: l.events,
								ipv6_prefix: 64
							}
						])
					)
				}
			]
		}
	];
}

/**
 * How much of a request's body is looked at. The rules read it with regular expressions: a form of
 * 1 MiB made for it held a processor for four seconds, one of this size for half of one.
 */
export const BODY_LOOKED_AT = 128 * 1024;

/**
 * The OWASP rules at their first level, tried against ordinary use (uploads of any size, WebDAV,
 * PUT and DELETE, streams, WebSocket) until none of it was refused.
 */
const findingsFormat = (masks: boolean): string => (masks ? 'atc_findings' : 'json');

export function wafDirectives(waf: SiteRules['waf'], masks: boolean): string {
	const bodyOff = (id: number, rule: string): string =>
		`SecRule ${rule} "id:${id},phase:1,pass,nolog,ctl:requestBodyAccess=Off"`;
	return [
		// Caddy keeps a firewall over a reload while its text is the same, and with it the log it was
		// made for: without another text it went on quoting requests after `wafLog` had changed
		`# findings: ${findingsFormat(masks)}`,
		'Include @coraza.conf-recommended',
		`SecRequestBodyLimit ${BODY_LOOKED_AT}`,
		// what lies past the limit goes on unread; the whole request used to be refused
		'SecRequestBodyLimitAction ProcessPartial',
		'SecResponseBodyAccess Off',
		'SecAuditEngine Off',
		// a body cut at the limit is no broken one: the checks of its form would refuse every upload
		'SecRule INBOUND_DATA_ERROR "@eq 1" "id:1000001,phase:2,pass,nolog,' +
			'ctl:ruleRemoveById=200002,ctl:ruleRemoveById=200003,ctl:ruleRemoveById=200004"',
		// files as such (a picture, an archive) are no text to look for attacks in
		bodyOff(
			1_000_002,
			'REQUEST_HEADERS:Content-Type "!@rx (?i)^(?:application/x-www-form-urlencoded|multipart/|text/|[^;]*(?:json|xml))"'
		),
		bodyOff(1_000_003, '&REQUEST_HEADERS:Content-Type "@eq 0"'),
		'Include @crs-setup.conf.example',
		'Include @owasp_crs/*.conf',
		// lists of allowed methods, content types and headers: an app may use others
		'SecRuleRemoveById 911100 920340 920420 920450',
		...(waf.skip.length ? [`SecRuleRemoveById ${waf.skip.join(' ')}`] : []),
		`SecRuleEngine ${waf.mode === 'block' ? 'On' : 'DetectionOnly'}`
	].join('\n');
}

/** `log_append` puts the firewall's own number of the request beside the visit, to find its findings by. */
export function wafRoute(waf: SiteRules['waf'], masks: boolean): Route[] {
	if (waf.mode === 'off') return [];
	return [
		{
			...(waf.open.length ? { match: [{ not: [{ path: waf.open }] }] } : {}),
			handle: [
				{ handler: 'log_append', key: 'waf', value: '{http.transaction_id}' },
				{ handler: 'waf', load_owasp_crs: true, directives: wafDirectives(waf, masks) }
			]
		}
	];
}

/** What the two write themselves: a refused request is in the log of its site, not in the journal. */
export const SHIELD_LOGGERS = ['http.handlers.waf', 'http.handlers.rate_limit'];

/**
 * The findings of the firewall, of all sites (it does not say which): the agent joins them to the
 * visits. The firewall quotes the part it found, which can be anything a visitor typed, a password
 * too: the encoder of the panel's build (caddy/findings.go) leaves that out before it is written.
 * `masks`: that build runs; the one of before does not know the encoder, until the night renews it.
 */
export const wafLog = (masks: boolean): Record<string, unknown> => ({
	include: ['http.handlers.waf'],
	writer: {
		output: 'file',
		filename: '/var/log/caddy/waf.log',
		mode: '0600',
		roll_size_mb: 5,
		roll_keep: 3,
		roll_keep_days: 14,
		roll_gzip: false
	},
	encoder: { format: findingsFormat(masks) }
});

const page = (code: number, body: string): Route => ({
	match: [{ expression: `{http.error.status_code} == ${code}` }],
	handle: [
		{
			handler: 'static_response',
			status_code: '{http.error.status_code}',
			headers: {
				'Content-Type': ['text/html; charset=utf-8'],
				'Cache-Control': ['no-store']
			},
			body
		}
	]
});
/** Without them a refused visitor saw an empty page. `Retry-After` is the limit's own. */
export const SHIELD_ERRORS: Route[] = [page(429, TOO_MANY_PAGE), page(403, BLOCKED_PAGE)];
