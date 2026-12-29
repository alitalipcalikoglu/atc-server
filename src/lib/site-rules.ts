// Site access and redirect rules as the site page shows them (server side: src/lib/server/sites/site-rules.ts).
export const CANONICAL_CHOICES = ['none', 'www', 'apex'] as const;
export type Canonical = (typeof CANONICAL_CHOICES)[number];

/** The name an address answers at: `www` puts www. in front, `apex` takes it away. */
export function canonicalHost(domain: string, canonical: Canonical): string {
	if (!domain || domain.startsWith('*.')) return domain;
	if (canonical === 'www') return domain.startsWith('www.') ? domain : `www.${domain}`;
	if (canonical === 'apex') return domain.replace(/^www\./, '');
	return domain;
}

/** What the web application firewall of a site does with what it finds. */
export const WAF_MODES = ['off', 'watch', 'block'] as const;
export type WafMode = (typeof WAF_MODES)[number];

/** The Caddy that has the request limit and the firewall, as the page of a site shows it. */
export type FilterView = {
	/** Its version; null: the packaged Caddy runs. */
	active: string | null;
	/** The agent answered. */
	reachable: boolean;
	/** The build this panel release brings. */
	newest: string;
	/** Names of the sites that use it. */
	sites: string[];
};

/** Caddy keeps the times of so many requests for every visitor: 24 bytes each. */
export const LIMIT_MAX_EVENTS = 1000;

export type SiteRulesView = {
	/** What is stored cannot be read: the site is closed, and the fields below are empty. */
	unreadable: boolean;
	canonical: Canonical;
	/** Plain HTTP to HTTPS (sites with automatic HTTPS). */
	https: boolean;
	/** `/old /new 301` per line. */
	redirects: string;
	/** The password-protection user, or null when the site is open. */
	authUser: string | null;
	/** One address or network per line. */
	allow: string;
	maintenance: { on: boolean; message: string };
	/** `Name: value` per line. */
	headers: string;
	/** `/path target` per line. */
	paths: string;
	/** `/path how-long` per line. */
	cache: string;
	/** Cloudflare's cache is cleared after each deploy. */
	purge: boolean;
	/** Its visits are written down. */
	log: boolean;
	/** With what follows the `?` of an address. */
	logQuery: boolean;
	/** `/path 10/1m` per line. */
	limits: string;
	/** `skip`: the numbers of the rules left out; `open`: the paths not looked at; one per line. */
	waf: { mode: WafMode; skip: string; open: string };
};
