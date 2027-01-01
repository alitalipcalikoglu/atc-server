// What a site is for Caddy: its names, its target and its rules, checked.
import { domainToASCII, domainToUnicode } from 'node:url';
import { DOMAIN } from '#lib/shared/domain.js';
import { LIMIT_MAX_EVENTS, WAF_MODES } from '#lib/site-rules.js';
import { z } from 'zod';

/**
 * A name as it is kept and served: `çiçek.com` becomes `xn--iek-1lab.com`. A name with such
 * letters used to be refused as written, with nothing said about the form that would be taken.
 */
const asciiDomain = (name: string): string => domainToASCII(name.trim()).toLowerCase();
/**
 * What was typed, in the form it is kept in; as it is where it has none, for the check to refuse.
 * An address is none: of `a.com/x` the conversion would keep `a.com` without a word.
 */
export const typedDomain = (name: string): string =>
	(/[/\\?#%]/.test(name) ? '' : asciiDomain(name)) || name.trim().toLowerCase();
/** The same name as people read it; the name itself when it has no other form. */
export const readableDomain = (name: string): string => domainToUnicode(name) || name;

export const domainSchema = z
	.string()
	.max(253)
	.transform(typedDomain)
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
	/**
	 * Open only to the browser that came with this key (`gatePath`): a new app whose first visitor
	 * would be its administrator. Null: open.
	 */
	gate: z
		.string()
		.regex(/^[A-Za-z0-9_-]{20,64}$/)
		.nullable()
		.default(null),
	/** The key lets nobody in past this moment, the browsers it let in before neither. Null: never. */
	gateUntil: z.iso.datetime().nullable().default(null),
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
	purge: z.boolean().default(false),
	/** Every visit is written down (`accessLogs` in config.ts). */
	log: z.boolean().default(true),
	/** With what follows the `?` of an address; off for sites that carry secrets there. */
	logQuery: z.boolean().default(true),
	/** Requests of one visitor within a time, by path; past it the answer is 429 (shield.ts). */
	limits: z
		.array(
			z.object({
				path: z.string().max(512),
				events: z.number().int().min(1).max(LIMIT_MAX_EVENTS),
				seconds: z.number().int().min(1).max(3600)
			})
		)
		.max(20)
		.default([]),
	/** The web application firewall: `watch` writes down what it finds, `block` refuses it. */
	waf: z
		.object({
			mode: z.enum(WAF_MODES),
			/** Rules of the set that are left out, by number. */
			skip: z.array(z.number().int()).max(100),
			/** Paths it does not look at (an editor of an app sends code as ordinary use). */
			open: z.array(z.string().max(512)).max(50).default([])
		})
		.default({ mode: 'off', skip: [], open: [] })
});
export type SiteRules = z.infer<typeof siteRulesSchema>;
export const EMPTY_RULES: SiteRules = siteRulesSchema.parse({});

/** `host:port`; with `https://` in front the server behind it is asked over TLS. */
export const UPSTREAM = /^(https:\/\/)?[a-z0-9.-]+:\d{1,5}$/;

/**
 * Whether `v` is a target somebody may type: the form above, with a port that exists. The one
 * check of the site form and of the path rules: `:0` and `:99999` passed the form and reached
 * visitors as a 502. Stored rows are read with the pattern alone, so that one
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
	/** The PHP app behind it believes only this header (apps/php-front.ts). */
	front: z.string().optional(),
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
				front: z.string().optional(),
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
	/** Where Caddy reaches the panel, before its port (server/listen.mjs). */
	socket?: string | null;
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
